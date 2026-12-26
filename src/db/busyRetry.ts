/**
 * Retry for writes the database refused because another write held the lock.
 *
 * SQLite takes one writer at a time. Turso does not always queue the second one: two
 * writes that arrive together can get `SQLITE_BUSY: database is locked` within ~50 ms
 * (measured on production 2026-12-26, where it failed about half of the MCP
 * `update_page` calls). The lock itself is held for milliseconds, so a short wait is
 * all it takes.
 *
 * Retrying is safe at this level and only at this level: a refused statement changed
 * nothing, and a refused `batch` is rolled back as a whole. An interactive transaction
 * is retried only while it OPENS — its callback may have side effects, so it is never
 * run twice. That is why `transaction()` takes the write lock up front here.
 */
import type { Client, Transaction, TransactionMode } from '@libsql/client';

/** Long enough for a bulk call's own writes to pass one by one, short enough for a request. */
const MAX_WAIT_MS = 5_000;
const FIRST_DELAY_MS = 20;
const MAX_DELAY_MS = 250;

/** `SQLITE_BUSY` and its variants, also when Drizzle wrapped the driver's error. */
export function isBusyError(err: unknown): boolean {
  let current = err;
  for (let depth = 0; current && depth < 5; depth++) {
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === 'string' && code.startsWith('SQLITE_BUSY')) return true;
    current = cause;
  }
  return false;
}

export async function withBusyRetry<T>(run: () => Promise<T>, maxWaitMs = MAX_WAIT_MS): Promise<T> {
  const deadline = Date.now() + maxWaitMs;
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      if (!isBusyError(err)) throw err;
      // Random within the step, so writes that collided do not collide again.
      const step = Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** attempt);
      const delay = step / 2 + Math.random() * (step / 2);
      if (Date.now() + delay > deadline) throw err;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/** Makes every `execute`, `batch` and `transaction` of `client` wait out a busy lock. */
export function retryWhenBusy(client: Client, maxWaitMs = MAX_WAIT_MS): Client {
  const execute = client.execute.bind(client) as (...args: unknown[]) => Promise<unknown>;
  const batch = client.batch.bind(client) as (...args: unknown[]) => Promise<unknown>;
  const transaction = client.transaction.bind(client);

  async function openTransaction(mode: TransactionMode): Promise<Transaction> {
    const tx = await transaction(mode);
    if (mode !== 'write') return tx;
    try {
      // Over HTTP, BEGIN IMMEDIATE only leaves with the first statement. Send it now: once
      // it is through, this transaction owns the lock and none of its statements can be busy.
      await tx.execute('SELECT 1');
      return tx;
    } catch (err) {
      tx.close();
      throw err;
    }
  }

  return Object.assign(client, {
    execute: (...args: unknown[]) => withBusyRetry(() => execute(...args), maxWaitMs),
    batch: (...args: unknown[]) => withBusyRetry(() => batch(...args), maxWaitMs),
    transaction: (mode: TransactionMode = 'write') => withBusyRetry(() => openTransaction(mode), maxWaitMs),
  });
}
