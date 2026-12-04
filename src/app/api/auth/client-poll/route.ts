import { consumeClientToken } from '@/lib/client-auth-store';
import { clientIp, createRateLimiter } from '@/lib/server/rateLimit';

// Polled by the desktop client every 2 s after opening the browser login page.
// Returns { ready: true, token } once the user completes login, then clears the entry.
//
// `Cache-Control: no-store` is critical: without it, browsers / webviews can
// memo-cache the first `{ready: false}` GET response and keep returning it
// indefinitely — making the desktop login appear to "hang" even after the
// browser side finished.
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0, must-revalidate' };

// Same allowance as the CLI install poll (V2 R10.5): 30/min per waiting app, room for a
// few behind one address. Over it the reply is a 429 that still reads `{ ready: false }`,
// so the login screen just keeps polling.
const pollLimiter = createRateLimiter({ limit: 120, windowMs: 60_000 });

export async function GET(request: Request) {
  const ip = clientIp(request.headers);
  if (!pollLimiter.allow(ip)) {
    return Response.json(
      { ready: false },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(pollLimiter.retryAfter(ip)) } },
    );
  }
  const { searchParams } = new URL(request.url);
  const deviceId = searchParams.get('device_id');
  if (!deviceId) return Response.json({ ready: false }, { headers: NO_STORE });

  const token = await consumeClientToken(deviceId);
  if (!token) return Response.json({ ready: false }, { headers: NO_STORE });

  return Response.json({ ready: true, token }, { headers: NO_STORE });
}
