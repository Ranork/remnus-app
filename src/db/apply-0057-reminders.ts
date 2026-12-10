/**
 * Migration 0057 — reminders and notifications
 *
 * Adds three tables (see AGENTS.md → **Reminders and notifications**):
 *  - `reminder_rules` — a person's "remind me N minutes before" on one date column of a
 *    database (UNIQUE per user + database + column);
 *  - `push_subscriptions` — Web Push subscriptions of the person's browsers / installed
 *    PWAs (UNIQUE endpoint);
 *  - `reminder_deliveries` — what has been sent per channel, so a reminder goes out once.
 *
 * Purely additive: no existing table is rebuilt, so the `search_*` and `content_clock_*`
 * triggers are untouched. Idempotent (CREATE TABLE / CREATE INDEX IF NOT EXISTS).
 * Apply to BOTH local and Turso, BEFORE deploying the code that reads these tables:
 *   npx tsx src/db/apply-0057-reminders.ts                              (Turso — PRODUCTION, reads .env)
 *   DATABASE_URL="file:local.db" npx tsx src/db/apply-0057-reminders.ts (local)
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
    CREATE TABLE IF NOT EXISTS reminder_rules (
      id             TEXT PRIMARY KEY,
      user_id        TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      database_id    TEXT NOT NULL REFERENCES databases(id) ON DELETE CASCADE,
      column_id      TEXT NOT NULL,
      offset_minutes INTEGER NOT NULL DEFAULT 0,
      timezone       TEXT NOT NULL DEFAULT 'UTC',
      created_at     INTEGER NOT NULL,
      updated_at     INTEGER NOT NULL
    )
  `);
  await client.execute(
    `CREATE UNIQUE INDEX IF NOT EXISTS reminder_rules_user_column_unique
       ON reminder_rules (user_id, database_id, column_id)`,
  );
  await client.execute(
    `CREATE INDEX IF NOT EXISTS reminder_rules_database_id_idx ON reminder_rules (database_id)`,
  );

  await client.execute(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id              TEXT PRIMARY KEY,
      user_id         TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      endpoint        TEXT NOT NULL,
      p256dh          TEXT NOT NULL,
      auth            TEXT NOT NULL,
      locale          TEXT,
      user_agent      TEXT,
      created_at      INTEGER NOT NULL,
      last_success_at INTEGER
    )
  `);
  await client.execute(
    `CREATE UNIQUE INDEX IF NOT EXISTS push_subscriptions_endpoint_unique ON push_subscriptions (endpoint)`,
  );
  await client.execute(
    `CREATE INDEX IF NOT EXISTS push_subscriptions_user_id_idx ON push_subscriptions (user_id)`,
  );

  await client.execute(`
    CREATE TABLE IF NOT EXISTS reminder_deliveries (
      rule_id      TEXT NOT NULL REFERENCES reminder_rules(id) ON DELETE CASCADE,
      page_id      TEXT NOT NULL,
      fire_at      INTEGER NOT NULL,
      channel      TEXT NOT NULL,
      delivered_at INTEGER NOT NULL,
      PRIMARY KEY (rule_id, page_id, fire_at, channel)
    )
  `);
  await client.execute(
    `CREATE INDEX IF NOT EXISTS reminder_deliveries_delivered_at_idx ON reminder_deliveries (delivered_at)`,
  );

  console.log('Migration 0057 applied successfully.');
}

main().catch((err) => {
  console.error('Migration 0057 failed:', err);
  process.exit(1);
});
