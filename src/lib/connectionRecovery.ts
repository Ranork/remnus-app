/**
 * Coming back from a dropped connection (used by `[locale]/error.tsx`).
 *
 * A page's data arrives as a stream. When the connection is reset halfway through, React
 * can only throw what it was waiting for, so a network hiccup lands in the error boundary
 * and looks like a crash. Nothing is broken then: the page only has to be asked for again.
 */

/** What Chrome, Firefox, Safari and React itself call a request or stream that was cut off. */
const CONNECTION_MESSAGES = [
  /^network error$/i, // Chrome: the body stopped halfway
  /^failed to fetch\b/i, // Chrome: no response at all
  /^networkerror when attempting to fetch/i, // Firefox
  /^error in (input|body) stream/i, // Firefox
  /^load failed$/i, // Safari
  /^the network connection was lost/i, // Safari
  /^connection closed\.?$/i, // React: the stream ended before everything arrived
];

export function isConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  // A digest marks an error the SERVER threw; asking again right away would not help it.
  if ((error as { digest?: string }).digest) return false;
  return CONNECTION_MESSAGES.some((pattern) => pattern.test(error.message));
}

/** Waits before each automatic try. After the last one the person decides. */
const RETRY_DELAYS_MS = [400, 1_500, 4_000];
/** Tries are counted over this window, so a page that keeps failing cannot loop. */
const RETRY_WINDOW_MS = 60_000;
/** A try that has not brought the page back by now is given up on. */
const SETTLE_MS = 10_000;

// Module level on purpose: every failed try mounts the error screen anew.
let tries: number[] = [];

/** How long to wait before the next automatic try, or null when they are used up. */
export function nextRetryDelay(now = Date.now()): number | null {
  tries = tries.filter((at) => now - at < RETRY_WINDOW_MS);
  if (tries.length >= RETRY_DELAYS_MS.length) return null;
  const delay = RETRY_DELAYS_MS[tries.length];
  tries.push(now);
  return delay;
}

/** Any answer will do. Asked first because a failed retry makes Next load the whole page,
 *  which on a dead connection swaps the app for the browser's own error page. */
async function serverAnswers(): Promise<boolean> {
  try {
    await fetch('/favicon.ico', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(5_000) });
    return true;
  } catch {
    return false;
  }
}

/** Retries once the server answers again, or calls `giveUp`. Returns a function that stops it. */
export function recoverConnection(
  { retry, giveUp }: { retry: () => void; giveUp: () => void },
  reachable: () => Promise<boolean> = serverAnswers,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;

  const attempt = () => {
    const delay = nextRetryDelay();
    if (delay === null) {
      giveUp();
      return;
    }
    timer = setTimeout(async () => {
      const ok = await reachable();
      if (stopped) return;
      if (!ok) {
        attempt();
        return;
      }
      timer = setTimeout(giveUp, SETTLE_MS);
      retry();
    }, delay);
  };
  attempt();

  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
