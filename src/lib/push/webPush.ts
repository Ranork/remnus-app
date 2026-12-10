// Web Push sender: VAPID (RFC 8292) + aes128gcm payload encryption (RFC 8291), on
// Node's own crypto — no dependency. Server-only (node:crypto); the browser side is
// `src/lib/pwa/push.ts` and `public/remnus-sw.js`.
//
// Keys come from the environment, never the code:
//   VAPID_PUBLIC_KEY   base64url, uncompressed P-256 point (65 bytes) — also handed to browsers
//   VAPID_PRIVATE_KEY  base64url, the private scalar (32 bytes)
//   VAPID_SUBJECT      "mailto:…" or "https://…" — who push services contact about abuse
// `npm run push:vapid` prints a fresh pair.
import crypto from 'node:crypto';

export type PushTarget = { endpoint: string; p256dh: string; auth: string };

export type VapidKeys = { publicKey: string; privateKey: string; subject: string };

export type PushResult =
  | { ok: true; status: number }
  /** `gone`: the subscription no longer exists (404/410) — delete it. */
  | { ok: false; status: number; gone: boolean; error: string };

const b64u = {
  encode: (buf: Buffer | Uint8Array) => Buffer.from(buf).toString('base64url'),
  decode: (s: string) => Buffer.from(s, 'base64url'),
};

export function vapidKeysFromEnv(): VapidKeys | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject) return null;
  return { publicKey, privateKey, subject };
}

/** A fresh VAPID key pair, in the base64url forms the env variables take. */
export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64u.encode(ecdh.getPublicKey()), privateKey: b64u.encode(ecdh.getPrivateKey()) };
}

function vapidPrivateKeyObject(keys: VapidKeys): crypto.KeyObject {
  const pub = b64u.decode(keys.publicKey);
  if (pub.length !== 65 || pub[0] !== 0x04) throw new Error('VAPID_PUBLIC_KEY is not an uncompressed P-256 point');
  return crypto.createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: keys.privateKey,
      x: b64u.encode(pub.subarray(1, 33)),
      y: b64u.encode(pub.subarray(33, 65)),
    },
    format: 'jwk',
  });
}

/** The `Authorization: vapid t=…, k=…` header for one push service origin. */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, now = Date.now()): string {
  const aud = new URL(endpoint).origin;
  const header = b64u.encode(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  // Push services refuse an expiry more than 24 h out; 12 h is the usual choice.
  const claims = b64u.encode(Buffer.from(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: keys.subject })));
  const unsigned = `${header}.${claims}`;
  const signature = crypto.sign('sha256', Buffer.from(unsigned), { key: vapidPrivateKeyObject(keys), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64u.encode(signature)}, k=${keys.publicKey}`;
}

function hmac(key: Buffer, data: Buffer): Buffer {
  return crypto.createHmac('sha256', key).update(data).digest();
}

/** HKDF with SHA-256, for outputs of at most 32 bytes (one block), as RFC 8291 uses it. */
function hkdf(salt: Buffer, ikm: Buffer, info: Buffer, length: number): Buffer {
  const prk = hmac(salt, ikm);
  return hmac(prk, Buffer.concat([info, Buffer.from([1])])).subarray(0, length);
}

const RECORD_SIZE = 4096;

/**
 * Encrypts `plaintext` for one subscription (RFC 8291, a single aes128gcm record).
 * `senderKeys`/`salt` are only passed by the test; production makes fresh ones.
 */
export function encryptPayload(
  target: Pick<PushTarget, 'p256dh' | 'auth'>,
  plaintext: Buffer,
  opts: { senderKeys?: crypto.ECDH; salt?: Buffer } = {},
): Buffer {
  const uaPublic = b64u.decode(target.p256dh);
  const authSecret = b64u.decode(target.auth);
  if (uaPublic.length !== 65) throw new Error('p256dh is not an uncompressed P-256 point');
  if (authSecret.length < 16) throw new Error('auth secret is too short');
  // One record: payload + the 0x02 delimiter + 16 bytes of tag must fit in RECORD_SIZE.
  if (plaintext.length > RECORD_SIZE - 17) throw new Error('payload too large');

  const sender = opts.senderKeys ?? crypto.createECDH('prime256v1');
  if (!opts.senderKeys) sender.generateKeys();
  const asPublic = sender.getPublicKey();
  const ecdhSecret = sender.computeSecret(uaPublic);
  const salt = opts.salt ?? crypto.randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

/** Sends one push message. Never throws: network errors come back as a failed result. */
export async function sendWebPush(
  target: PushTarget,
  payload: unknown,
  keys: VapidKeys,
  opts: { ttlSeconds?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high'; topic?: string } = {},
): Promise<PushResult> {
  try {
    const body = encryptPayload(target, Buffer.from(JSON.stringify(payload)));
    const headers: Record<string, string> = {
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(opts.ttlSeconds ?? 3600),
      Urgency: opts.urgency ?? 'high',
      Authorization: vapidAuthorization(target.endpoint, keys),
    };
    // A Topic replaces an undelivered message with the same topic (≤ 32 base64url chars).
    if (opts.topic) headers.Topic = opts.topic.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);

    const res = await fetch(target.endpoint, { method: 'POST', headers, body: new Uint8Array(body), signal: AbortSignal.timeout(10_000) });
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status };
    const text = await res.text().catch(() => '');
    return { ok: false, status: res.status, gone: res.status === 404 || res.status === 410, error: text.slice(0, 200) };
  } catch (err) {
    return { ok: false, status: 0, gone: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * The push services browsers hand out endpoints on: Chrome/Edge-Chromium/Android (FCM),
 * Firefox (Mozilla autopush), Edge on Windows (WNS), Safari and iOS home-screen apps
 * (Apple). The server POSTs to whatever endpoint a browser sent, so anything else is
 * refused — an endpoint is user input, and this keeps it from aiming the server at an
 * arbitrary host.
 */
const PUSH_SERVICE_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com', 'push.apple.com'];

export function isAcceptablePushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '') return false;
  const host = url.hostname.toLowerCase();
  return PUSH_SERVICE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}
