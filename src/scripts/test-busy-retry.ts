/**
 * Writes that meet a busy database lock (src/db/busyRetry.ts, services/snapshots.ts):
 *
 *  - a write refused with `SQLITE_BUSY` is sent again until the lock is free, any other
 *    error is not, and the wait is bounded;
 *  - `execute`, `batch` and `transaction` of a wrapped client all wait it out, and a
 *    transaction is handed over only once it owns the lock, so its callback runs once;
 *  - `updatePageById` writes the new body and the version it supersedes in one batch, for
 *    a page and for a row, and a version that can't be written never blocks the save.
 *
 * **Local only.** It writes rows and deletes them again; it refuses a non-`file:` URL.
 *
 *   DATABASE_URL="file:local.db" npm run test:busy-retry
 */
import 'dotenv/config';

import type { Client } from '@libsql/client';
import { eq } from 'drizzle-orm';
import Module from 'module';
import { db } from '@/db';
import { isBusyError, retryWhenBusy, withBusyRetry } from '@/db/busyRetry';
import { databases, pageSnapshots, pages, standalonePages, users, workspaceItems, workspaceMembers, workspaces } from '@/db/schema';

const url = process.env.DATABASE_URL ?? 'file:local.db';
if (!url.startsWith('file:')) {
  console.error(`Refusing to run against a remote database (${url.split('@').pop()}). Set DATABASE_URL="file:local.db".`);
  process.exit(1);
}

// `server-only` only resolves inside Next; outside it, point it at Next's own empty stub.
const moduleWithResolver = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
const resolveFilename = moduleWithResolver._resolveFilename;
moduleWithResolver._resolveFilename = (request, ...rest) =>
  resolveFilename(request === 'server-only' ? 'next/dist/compiled/server-only/empty.js' : request, ...rest);

let passed = 0;
const failures: string[] = [];
function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    passed += 1;
    console.log(`  ok   ${label}`);
  } else {
    failures.push(label);
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const busy = () => Object.assign(new Error('SQLITE_BUSY: SQLite error: database is locked'), { code: 'SQLITE_BUSY' });

async function retryRules() {
  console.log('Retry rules');
  check('a wrapped busy error is recognised', isBusyError(new Error('Failed query', { cause: busy() })));
  check('another database error is not', !isBusyError(Object.assign(new Error('x'), { code: 'SQLITE_CONSTRAINT' })));

  let calls = 0;
  const value = await withBusyRetry(async () => { if (++calls < 4) throw busy(); return 'saved'; });
  check('a busy write is sent again until it lands', value === 'saved' && calls === 4, `${calls} calls`);

  calls = 0;
  await withBusyRetry(async () => { calls += 1; throw new Error('no such table'); }).catch(() => {});
  check('any other error is not retried', calls === 1, `${calls} calls`);

  const started = Date.now();
  const error = await withBusyRetry(async () => { throw busy(); }, 300).catch((err) => err);
  check('the wait is bounded and ends with the busy error', isBusyError(error) && Date.now() - started <= 400, `${Date.now() - started} ms`);
}

/** A client whose first `refusals` calls of each kind meet a busy lock, as Turso answers them. */
function lockedClient(refusals: number) {
  const calls = { execute: 0, batch: 0, begin: 0, closed: 0, statements: [] as string[] };
  const client = {
    execute: async () => { if (++calls.execute <= refusals) throw busy(); return 'executed'; },
    batch: async () => { if (++calls.batch <= refusals) throw busy(); return ['batched']; },
    // Like the HTTP client: opening never fails, BEGIN goes out with the first statement.
    transaction: async () => {
      let begun = false;
      return {
        execute: async (sql: string) => {
          if (!begun && ++calls.begin <= refusals) throw busy();
          begun = true;
          calls.statements.push(sql);
        },
        commit: async () => {},
        close: () => { calls.closed += 1; },
      };
    },
  };
  return { calls, client: retryWhenBusy(client as unknown as Client) };
}

async function wrappedClient() {
  console.log('A client on a busy database');
  const { calls, client } = lockedClient(2);
  check('execute waits it out', String(await client.execute('INSERT')) === 'executed' && calls.execute === 3, `${calls.execute} calls`);
  check('batch waits it out', String(await client.batch(['INSERT'])) === 'batched' && calls.batch === 3, `${calls.batch} calls`);
  const tx = await client.transaction('write');
  check('a transaction is handed over only once it owns the lock', calls.begin === 3 && calls.closed === 2, `${calls.begin} begins, ${calls.closed} closed`);
  await tx.execute('UPDATE');
  check('its own statements run once', calls.statements.join() === 'SELECT 1,UPDATE', calls.statements.join());
}

const SUFFIX = `test-busy-${Date.now()}`;
const userId = `${SUFFIX}-user`;
const W = `${SUFFIX}-w`;
const PAGE = `${SUFFIX}-page`;
const DB_ITEM = `${SUFFIX}-dbitem`;
const DB_ID = `${SUFFIX}-db`;
const ROW = `${SUFFIX}-row`;

async function versionedSave() {
  console.log('Body and version in one write');
  const { updatePageById } = await import('@/lib/services/workspace');
  const { deleteWorkspaceData } = await import('@/lib/services/workspaceDeletion');
  const now = new Date();
  try {
    await db.insert(users).values({ id: userId, email: `${SUFFIX}@example.invalid` });
    await db.insert(workspaces).values({ id: W, name: SUFFIX, billingOwnerId: userId, createdAt: now, updatedAt: now });
    await db.insert(workspaceMembers).values({ workspaceId: W, userId, role: 'owner', createdAt: now });
    await db.insert(workspaceItems).values([
      { id: PAGE, workspaceId: W, type: 'page', title: 'Page', createdAt: now, updatedAt: now },
      { id: DB_ITEM, workspaceId: W, type: 'database', title: 'Database', createdAt: now, updatedAt: now },
    ]);
    await db.insert(standalonePages).values({ id: `${SUFFIX}-body`, itemId: PAGE, content: 'first', createdAt: now, updatedAt: now });
    await db.insert(databases).values({ id: DB_ID, itemId: DB_ITEM, name: 'Database', schema: [], createdAt: now, updatedAt: now });
    await db.insert(pages).values({ id: ROW, databaseId: DB_ID, title: 'Row', content: 'first', properties: {}, createdAt: now, updatedAt: now });

    const bodyOf = async (id: string) => id === ROW
      ? (await db.select({ c: pages.content }).from(pages).where(eq(pages.id, id)))[0]?.c
      : (await db.select({ c: standalonePages.content }).from(standalonePages).where(eq(standalonePages.itemId, id)))[0]?.c;
    const versionsOf = async (id: string) =>
      (await db.select({ c: pageSnapshots.content }).from(pageSnapshots).where(eq(pageSnapshots.originalId, id))).map((r) => r.c);
    const agent = { kind: 'agent' as const, label: 'Agent' };

    for (const [label, id] of [['page', PAGE], ['row', ROW]] as const) {
      await updatePageById(W, id, { content: 'second' }, undefined, agent);
      check(`${label}: the new body is saved with the version it replaced`, await bodyOf(id) === 'second' && (await versionsOf(id)).join() === 'first', (await versionsOf(id)).join());
      await updatePageById(W, id, { content: 'second' }, undefined, agent);
      check(`${label}: saving the same body again adds no version`, (await versionsOf(id)).length === 1);
      // The token id breaks a foreign key, so the version alone can't be written.
      await updatePageById(W, id, { content: 'third' }, undefined, { ...agent, tokenId: 'no-such-token' });
      check(`${label}: a version that can't be written does not block the save`, await bodyOf(id) === 'third' && (await versionsOf(id)).length === 1, `${await bodyOf(id)}, ${(await versionsOf(id)).length} versions`);
    }

    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => updatePageById(W, i % 2 ? PAGE : ROW, { append: `line ${i}` }, undefined, agent)));
    check('twelve edits at once are all accepted', results.every((r) => r.status === 'fulfilled'));
  } finally {
    await deleteWorkspaceData(W);
    await db.delete(users).where(eq(users.id, userId));
  }
}

async function main() {
  await retryRules();
  await wrappedClient();
  await versionedSave();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
