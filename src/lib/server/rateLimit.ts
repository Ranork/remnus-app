// Fixed-window request limits kept in memory (V2 R10.5). One limiter per surface:
// MCP calls per token, and per client IP the anonymous endpoints that write or poll
// (contact form, demo sign-in, OAuth client registration, the device-login polls).
//
// The counts live in the server instance, so a cold start or a second Vercel instance
// starts from zero: this stops one noisy client, not a distributed one. That is the
// trade-off the contact form already made — an external store would be a new
// dependency for endpoints that are cheap to serve.

type Window = { count: number; resetAt: number };

export type RateLimiter = {
  /** Counts one hit for `key`; false once the key has used up its window. */
  allow(key: string): boolean;
  /** Seconds until `key`'s window resets — for a `Retry-After` header. */
  retryAfter(key: string): number;
};

export function createRateLimiter({ limit, windowMs }: { limit: number; windowMs: number }): RateLimiter {
  const windows = new Map<string, Window>();
  let calls = 0;

  return {
    allow(key) {
      const now = Date.now();
      // Expired windows are swept every 100 calls, so a stream of one-off keys
      // (every IP that ever polled) does not grow the map for the instance's lifetime.
      if (++calls >= 100) {
        calls = 0;
        for (const [k, w] of windows) if (w.resetAt <= now) windows.delete(k);
      }
      const current = windows.get(key);
      if (!current || current.resetAt <= now) {
        windows.set(key, { count: 1, resetAt: now + windowMs });
        return true;
      }
      if (current.count >= limit) return false;
      current.count++;
      return true;
    },
    retryAfter(key) {
      const current = windows.get(key);
      if (!current) return 0;
      return Math.max(1, Math.ceil((current.resetAt - Date.now()) / 1000));
    },
  };
}

/** The caller's IP as the edge reports it. Vercel overwrites `x-forwarded-for` with
 *  the real client address, so its first value is trustworthy there; a self-hosted
 *  proxy should do the same. 'unknown' groups every caller without one. */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (forwarded) return forwarded;
  return headers.get('x-real-ip')?.trim() || 'unknown';
}
