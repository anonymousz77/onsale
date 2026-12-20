import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSchemaCurrent, SCHEMA_VERSION } from '../src/db/migrate.js';
import { setup, type TestContext } from './helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(() => ctx.close());

describe('boot schema check', () => {
  it('SCHEMA_VERSION names the newest migration file', async () => {
    const dir = fileURLToPath(new URL('../migrations', import.meta.url));
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    expect(SCHEMA_VERSION).toBe(files.at(-1));
  });

  it('passes on a migrated database and fails fast when the newest migration is missing', async () => {
    await expect(assertSchemaCurrent(ctx.db)).resolves.toBeUndefined();
    const { rows } = await ctx.db.query('DELETE FROM schema_migrations WHERE name = $1 RETURNING applied_at', [SCHEMA_VERSION]);
    try {
      await expect(assertSchemaCurrent(ctx.db)).rejects.toThrow(/behind.*npm run release/s);
    } finally {
      await ctx.db.query('INSERT INTO schema_migrations (name, applied_at) VALUES ($1, $2)', [SCHEMA_VERSION, rows[0].applied_at]);
    }
  });
});
