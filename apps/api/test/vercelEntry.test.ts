import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Vercel's zero-config Fastify detection serves the first of these files that imports
// fastify (vercel CLI 69). src/app.ts imports fastify too, but only exports a builder, so
// a function that started from it crashed with "Invalid export". src/index.ts must win.
const CANDIDATES = ['app', 'index', 'server', 'src/index', 'src/app', 'src/server'].flatMap((base) =>
  ['cjs', 'js', 'mjs', 'mts', 'ts', 'cts'].map((ext) => `${base}.${ext}`),
);
const IMPORTS_FASTIFY = /(?:from|require|import)\s*(?:\(\s*)?["']fastify["']\s*(?:\))?/;

describe('Vercel entry point', () => {
  it('is src/index.ts, which starts the real server', () => {
    const root = join(import.meta.dirname, '..');
    const entry = CANDIDATES.find((f) => existsSync(join(root, f)) && IMPORTS_FASTIFY.test(readFileSync(join(root, f), 'utf8')));
    expect(entry).toBe('src/index.ts');
    expect(readFileSync(join(root, 'src/index.ts'), 'utf8')).toMatch(/import ['"]\.\/server\.js['"]/);
  });
});
