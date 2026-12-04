export const runtime = 'nodejs';

import { db } from '@/db';
import { oauthClients } from '@/db/schema';
import { clientIp, createRateLimiter } from '@/lib/server/rateLimit';

// Registration is anonymous by design (RFC 7591: an MCP client registers before anyone
// signs in), so it is the one open endpoint that writes a row per call. Capped per IP
// and per field so it cannot be used to grow the table (V2 R10.5). Real clients register
// once per connection; hosted connectors register from shared egress IPs, hence the
// generous hourly allowance rather than a tight per-minute one.
const registrationLimiter = createRateLimiter({ limit: 30, windowMs: 60 * 60 * 1000 });
const MAX_BODY_BYTES = 16 * 1024;
const MAX_CLIENT_NAME = 200;
const MAX_REDIRECT_URIS = 10;
const MAX_URI_LENGTH = 2048;
const MAX_LIST = 5;
const MAX_TOKEN = 64;

// RFC 7591 Dynamic Client Registration
export async function POST(req: Request) {
  const ip = clientIp(req.headers);
  if (!registrationLimiter.allow(ip)) {
    return Response.json(
      { error: 'too_many_requests', error_description: 'Too many client registrations from this address. Try again later.' },
      { status: 429, headers: { 'Retry-After': String(registrationLimiter.retryAfter(ip)), 'Access-Control-Allow-Origin': '*' } },
    );
  }

  const raw = await req.text().catch(() => null);
  if (raw === null) return error('invalid_client_metadata', 'Request body must be JSON', 400);
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
    return error('invalid_client_metadata', 'Client metadata is too large', 413);
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
  } catch {
    return error('invalid_client_metadata', 'Request body must be JSON', 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return error('invalid_client_metadata', 'Request body must be a JSON object', 400);
  }

  const clientName = (typeof body.client_name === 'string' && body.client_name.trim()
    ? body.client_name.trim()
    : 'Unknown Client').slice(0, MAX_CLIENT_NAME);

  const redirectUris = body.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0) {
    return error('invalid_redirect_uri', 'redirect_uris is required', 400);
  }
  if (redirectUris.length > MAX_REDIRECT_URIS) {
    return error('invalid_redirect_uri', `At most ${MAX_REDIRECT_URIS} redirect_uris are allowed`, 400);
  }
  const uris = redirectUris as string[];
  for (const uri of uris) {
    if (typeof uri !== 'string') return error('invalid_redirect_uri', 'redirect_uris must be strings', 400);
    if (uri.length > MAX_URI_LENGTH) return error('invalid_redirect_uri', 'Redirect URI is too long', 400);
    // Allow http for localhost (desktop clients), require https otherwise
    try {
      const u = new URL(uri);
      if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') {
        return error('invalid_redirect_uri', `Redirect URI must use https: ${uri}`, 400);
      }
    } catch {
      return error('invalid_redirect_uri', `Invalid URI: ${uri}`, 400);
    }
  }

  const grantTypes = tokenList(body.grant_types) ?? ['authorization_code'];
  const responseTypes = tokenList(body.response_types) ?? ['code'];
  const tokenEndpointAuthMethod = typeof body.token_endpoint_auth_method === 'string'
    ? body.token_endpoint_auth_method.slice(0, MAX_TOKEN)
    : 'none';

  const clientId = crypto.randomUUID();
  const now = new Date();

  await db.insert(oauthClients).values({
    clientId,
    clientName,
    redirectUris: uris,
    grantTypes,
    responseTypes,
    tokenEndpointAuthMethod,
    createdAt: now,
  });

  const BASE = process.env.NEXTAUTH_URL ?? 'https://remnus.com';

  return Response.json(
    {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: uris,
      grant_types: grantTypes,
      response_types: responseTypes,
      token_endpoint_auth_method: tokenEndpointAuthMethod,
      client_id_issued_at: Math.floor(now.getTime() / 1000),
      token_endpoint: `${BASE}/api/oauth/token`,
    },
    { status: 201, headers: { 'Access-Control-Allow-Origin': '*' } },
  );
}

export function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  });
}

/** A short list of short strings (grant/response types), or null to use the default. */
function tokenList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const list = value.filter((v): v is string => typeof v === 'string').slice(0, MAX_LIST).map((v) => v.slice(0, MAX_TOKEN));
  return list.length > 0 ? list : null;
}

function error(code: string, description: string, status: number) {
  return Response.json({ error: code, error_description: description }, { status });
}
