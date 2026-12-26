import { pathToFileURL } from 'node:url';
import { withTx, type Db } from './pool.js';
import { DEMO_EVENT_SLUG, DEMO_LAYOUT, demoSeats } from './demoLayout.js';
export { DEMO_EVENT_SLUG, DEMO_LAYOUT, demoSeats, type SectionLayout } from './demoLayout.js';

export async function seedDemo(db: Db, opts: { onsaleInSec?: number } = {}): Promise<string> {
  const onsaleAt = new Date(Date.now() + (opts.onsaleInSec ?? 0) * 1000);
  const startsAt = new Date(Date.now() + 30 * 24 * 3600 * 1000);

  // One transaction, so nobody ever sees the event without its seats. ON CONFLICT makes
  // concurrent seeds (several instances booting at once) wait for the winner, then reuse it.
  return withTx(db, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO events (slug, name, venue, starts_at, onsale_at, layout)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (slug) DO NOTHING RETURNING id`,
      [
        DEMO_EVENT_SLUG,
        'Midnight Signal — Live in Concert',
        'Harbourfront Arena',
        startsAt,
        onsaleAt,
        JSON.stringify(DEMO_LAYOUT),
      ],
    );
    if (!rows[0]) {
      const existing = await tx.query<{ id: string }>('SELECT id FROM events WHERE slug = $1', [DEMO_EVENT_SLUG]);
      return existing.rows[0]!.id;
    }
    const eventId = rows[0].id;

    // Bulk insert all seats in one statement via unnest.
    const all = demoSeats();
    const sections = all.map((s) => s.section);
    const rowLabels = all.map((s) => s.row);
    const numbers = all.map((s) => s.number);
    const prices = all.map((s) => s.priceCents);
    await tx.query(
      `INSERT INTO seats (event_id, section, row_label, seat_number, price_cents)
       SELECT $1, * FROM unnest($2::text[], $3::text[], $4::int[], $5::int[])`,
      [eventId, sections, rowLabels, numbers, prices],
    );
    return eventId;
  });
}

// Run directly (`npm run seed`). pathToFileURL handles Windows paths (file:///F:/...).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { loadEnvFiles } = await import('../lib/loadEnv.js');
  loadEnvFiles();
  const { createPool } = await import('./pool.js');
  const { loadConfig } = await import('../config.js');
  const { migrate } = await import('./migrate.js');
  const db = createPool(loadConfig().DATABASE_URL);
  await migrate(db);
  const id = await seedDemo(db);
  console.log(`seeded demo event ${id}`);
  await db.end();
}
