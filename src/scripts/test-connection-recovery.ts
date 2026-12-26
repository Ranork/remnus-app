/**
 * Recovering from a dropped connection (src/lib/connectionRecovery.ts): which errors count
 * as one, and that the automatic tries wait for the server, stop when they are used up and
 * never fire after the error screen is gone. Pure, no network, no database.
 *
 *   npm run test:connection-recovery
 */
import { mock } from 'node:test';
import { isConnectionError, nextRetryDelay, recoverConnection } from '@/lib/connectionRecovery';

let failed = 0;
let passed = 0;
function check(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed += 1;
    console.log(`  ok   ${label}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${label} — got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  }
}

// ── which errors ──
for (const message of ['network error', 'Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed', 'Connection closed.']) {
  check(`"${message}" is a dropped connection`, isConnectionError(new TypeError(message)), true);
}
check('a render crash is not', isConnectionError(new Error('Minified React error #310')), false);
check('a server error is not, whatever it says', isConnectionError(Object.assign(new Error('Failed to fetch'), { digest: '123' })), false);
check('a thrown non-error is not', isConnectionError('network error'), false);

// ── the tries ──
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
/** Lets time pass in small steps, so promises between two timers get their turn. */
async function pass(ms: number) {
  for (let t = 0; t < ms; t += 100) {
    mock.timers.tick(100);
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }
}
/** A minute without tries: the count starts over. */
const forget = () => pass(61_000);

async function main() {
  const run = (answers: boolean[]) => {
    const seen = { probes: 0, retries: 0, gaveUp: 0 };
    const stop = recoverConnection(
      { retry: () => { seen.retries += 1; }, giveUp: () => { seen.gaveUp += 1; } },
      async () => answers[seen.probes++] ?? false,
    );
    return { seen, stop };
  };

  let r = run([true]);
  check('nothing happens at once', r.seen, { probes: 0, retries: 0, gaveUp: 0 });
  await pass(500);
  check('the server answers: the page is asked for again', r.seen, { probes: 1, retries: 1, gaveUp: 0 });
  r.stop();
  await forget();
  check('…and nothing more once the page is back', r.seen, { probes: 1, retries: 1, gaveUp: 0 });

  r = run([false, true]);
  await pass(500);
  check('no answer: no retry yet', r.seen, { probes: 1, retries: 0, gaveUp: 0 });
  await pass(1_600);
  check('the next answer brings it back', r.seen, { probes: 2, retries: 1, gaveUp: 0 });
  r.stop();
  await forget();

  r = run([]);
  await pass(20_000);
  check('three tries without an answer, then the person decides', r.seen, { probes: 3, retries: 0, gaveUp: 1 });
  r.stop();
  check('a new error screen within the minute gets no more', nextRetryDelay(), null);
  await forget();

  r = run([true]);
  await pass(11_000);
  check('a retry that brings nothing back is given up on', r.seen, { probes: 1, retries: 1, gaveUp: 1 });
  r.stop();
  await forget();

  r = run([true]);
  r.stop();
  await pass(20_000);
  check('leaving the screen stops it', r.seen, { probes: 0, retries: 0, gaveUp: 0 });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

void main();
