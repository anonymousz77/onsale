import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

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
});
