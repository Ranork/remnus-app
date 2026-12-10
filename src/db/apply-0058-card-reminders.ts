/**
 * Migration 0058 — card reminders
 *
 * Adds two tables (see AGENTS.md → **Reminders and notifications**):
 *  - `card_reminders` — a person's own reminder on ONE card (UNIQUE per user + page);
 *    `offset_minutes` NULL mutes that card even while their column rule is on;
 *  - `reminder_sends` — the delivery ledger keyed by person + card + fire time + channel,
 *    so a reminder goes out once whichever rule (column or card) produced it. The 0057
 *    `reminder_deliveries` table stays (read for what it recorded, no longer written).
 *
 * Purely additive: no existing table is rebuilt, so the `search_*` and `content_clock_*`
 * triggers are untouched. Idempotent (CREATE TABLE / CREATE INDEX IF NOT EXISTS).
 * Apply to BOTH local and Turso, BEFORE deploying the code that reads these tables:
 *   npx tsx src/db/apply-0058-card-reminders.ts                              (Turso — PRODUCTION, reads .env)
 *   DATABASE_URL="file:local.db" npx tsx src/db/apply-0058-card-reminders.ts (local)
 */
import * as dotenv from 'dotenv';
dotenv.config();

import { createClient } from '@libsql/client';

const url = process.env.DATABASE_URL!;
const authToken = process.env.DATABASE_AUTH_TOKEN;

const client = createClient(url.startsWith('file:') ? { url } : { url, authToken });

function target(): string {
  if (url.startsWith('file:')) return url;
  try {
    return `REMOTE ${new URL(url.replace(/^libsql:/, 'https:')).host}`;
  } catch {
    return 'REMOTE (unparseable URL)';
  }
}

async function main() {
  console.log(`Target: ${target()}`);

  await client.execute(`
    CREATE TABLE IF NOT EXISTS card_reminders (
      id             TEXT PRIMARY KEY,
      user_id        TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      database_id    TEXT NOT NULL REFERENCES databases(id) ON DELETE CASCADE,
      page_id        TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
      column_id      TEXT NOT NULL,
      offset_minutes INTEGER,
      timezone       TEXT NOT NULL DEFAULT 'UTC',
      created_at     INTEGER NOT NULL,
      updated_at     INTEGER NOT NULL
    )
  `);
  await client.execute(
    `CREATE UNIQUE INDEX IF NOT EXISTS card_reminders_user_page_unique ON card_reminders (user_id, page_id)`,
  );
  await client.execute(`CREATE INDEX IF NOT EXISTS card_reminders_page_id_idx ON card_reminders (page_id)`);
  await client.execute(`CREATE INDEX IF NOT EXISTS card_reminders_database_id_idx ON card_reminders (database_id)`);

  await client.execute(`
    CREATE TABLE IF NOT EXISTS reminder_sends (
      user_id      TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      page_id      TEXT NOT NULL,
      fire_at      INTEGER NOT NULL,
      channel      TEXT NOT NULL,
      delivered_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, page_id, fire_at, channel)
    )
  `);
  await client.execute(
    `CREATE INDEX IF NOT EXISTS reminder_sends_delivered_at_idx ON reminder_sends (delivered_at)`,
  );

  console.log('Migration 0058 applied successfully.');
}

main().catch((err) => {
  console.error('Migration 0058 failed:', err);
  process.exit(1);
});
