import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TEST_DB_URL, TEST_REDIS_URL } from './helpers.js';

// Vercel's zero-config Fastify detection serves one of these files that imports fastify.
// The CLI and the remote builder don't agree on the order (the builder took src/app.ts
// over src/index.ts, and that file only exported a builder, so the function crashed with
// "Invalid export"). So exactly one candidate may import fastify: src/index.ts.
const CANDIDATES = ['app', 'index', 'server', 'src/index', 'src/app', 'src/server'].flatMap((base) =>
  ['cjs', 'js', 'mjs', 'mts', 'ts', 'cts'].map((ext) => `${base}.${ext}`),
);
const IMPORTS_FASTIFY = /(?:from|require|import)\s*(?:\(\s*)?["']fastify["']\s*(?:\))?/;

describe('Vercel entry point', () => {
  it('is src/index.ts, which starts the real server', () => {
    const root = join(import.meta.dirname, '..');
    const entries = CANDIDATES.filter((f) => existsSync(join(root, f)) && IMPORTS_FASTIFY.test(readFileSync(join(root, f), 'utf8')));
    expect(entries).toEqual(['src/index.ts']);
    expect(readFileSync(join(root, 'src/index.ts'), 'utf8')).toMatch(/import ['"]\.\/server\.js['"]/);
  });

  // On Vercel, listen() is taken over by the platform and its promise never settles. A
  // top-level await on it keeps server.ts from ever finishing loading, so every request
  // hung until the platform gave up.
  it('does not wait for listen() while server.ts loads', () => {
    const server = readFileSync(join(import.meta.dirname, '../src/server.ts'), 'utf8');
    expect(server).toMatch(/app\.listen\(/);
    expect(server).not.toMatch(/await\s+app\.listen\(/);
  });

  // Vercel's module loader can't require() an ES module, which Node does by default. A
  // CommonJS dependency that requires an ESM-only package (@fastify/static did, through
  // swagger-ui) loads fine in tests and crashes every function invocation.
  it('builds without require(esm), as Vercel loads modules', () => {
    const root = join(import.meta.dirname, '..');
    // Compiled output under plain node: tsx's loader would compile ESM for require() and hide it.
    const outDir = mkdtempSync(join(root, '.entry-check-'));
    try {
      execFileSync(process.execPath, [join(root, '../../node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--outDir', outDir], {
        cwd: root,
        stdio: 'pipe',
      });
      const url = (f: string) => pathToFileURL(join(outDir, f)).href;
      const script = `
        const { loadConfig } = await import('${url('config.js')}');
        const { createPool } = await import('${url('db/pool.js')}');
        const { createRedis } = await import('${url('lib/redis.js')}');
        const { buildApp, createServices } = await import('${url('buildApp.js')}');
        const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: process.env.DB, REDIS_URL: process.env.RD });
        const db = createPool(config.DATABASE_URL);
        const redis = createRedis(config.REDIS_URL);
        const app = await buildApp(createServices(config, db, redis, console));
        await app.ready();
        await app.close();
        await Promise.allSettled([db.end(), redis.quit()]);
        console.log('built');`;
      const out = execFileSync(process.execPath, ['--no-experimental-require-module', '--input-type=module', '-e', script], {
        cwd: root,
        env: { ...process.env, DB: TEST_DB_URL, RD: TEST_REDIS_URL },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 60_000,
      });
      expect(out).toContain('built');
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 120_000);
});
