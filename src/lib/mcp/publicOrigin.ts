// Origin a client used to reach this app. Behind a reverse proxy `next start` builds
// `req.url` from its bind address (e.g. `http://localhost:3000`), so the proxy's
// X-Forwarded-Host / X-Forwarded-Proto win when present. Edge-safe: no Node imports.
//
// The headers are client-controlled when nothing in front of the app rewrites them
// (Vercel does), so a value is used only if it is a plain host[:port] / http(s);
// anything else falls back to `req.url`. The origin ends up in a quoted
// WWW-Authenticate parameter and in OAuth metadata, where a stray quote or scheme
// would hand the requester a broken document.
export function getPublicOrigin(req: Request): string {
  const url = new URL(req.url);
  const forwardedHost = firstValue(req.headers.get('x-forwarded-host'));
  const forwardedProto = firstValue(req.headers.get('x-forwarded-proto'))?.toLowerCase();
  const host = forwardedHost && HOST_PATTERN.test(forwardedHost) ? forwardedHost : url.host;
  const proto = forwardedProto === 'http' || forwardedProto === 'https'
    ? forwardedProto
    : url.protocol.replace(/:$/, '');
  return `${proto}://${host}`;
}

// A DNS name or IPv4 address, or a bracketed IPv6 literal, with an optional port.
const HOST_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i;

// Chained proxies append, so a header can arrive as `a, b`; the first hop is the client's.
function firstValue(header: string | null): string | null {
  const value = header?.split(',')[0]?.trim();
  return value ? value : null;
}
