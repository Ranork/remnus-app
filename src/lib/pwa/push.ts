// Browser side of reminder notifications (Web Push). The service worker is
// public/remnus-sw.js; the server side is src/lib/push/webPush.ts.
//
// Push needs a service worker, the Push API and notification permission. iOS/iPadOS only
// offers them to a site added to the Home Screen (iOS 16.4+) — in Safari's tabs the API
// is simply missing — so that case is told apart to show the right hint.

export const PUSH_SW_URL = '/remnus-sw.js';

export type PushSupport = 'supported' | 'ios-needs-install' | 'unsupported';

function isIos(): boolean {
  const ua = navigator.userAgent;
  // iPadOS 13+ reports itself as a Mac; touch points give it away.
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true;
}

export function pushSupport(): PushSupport {
  if (typeof window === 'undefined') return 'unsupported';
  const hasApi = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (isIos() && !isStandalone()) return 'ios-needs-install';
  return hasApi ? 'supported' : 'unsupported';
}

export function notificationPermission(): NotificationPermission | 'unsupported' {
  return typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported';
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration('/');
  if (existing?.active?.scriptURL.endsWith(PUSH_SW_URL)) return existing;
  await navigator.serviceWorker.register(PUSH_SW_URL, { scope: '/' });
  return navigator.serviceWorker.ready;
}

/** This browser's current subscription, without asking for anything. */
export async function currentPushSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== 'supported') return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return (await reg?.pushManager.getSubscription()) ?? null;
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

export type EnableResult =
  | { ok: true; subscription: PushSubscriptionJSON }
  | { ok: false; reason: 'denied' | 'unsupported' | 'failed' };

/** Asks for permission (from a click), registers the worker and subscribes. */
export async function enablePush(vapidPublicKey: string): Promise<EnableResult> {
  if (pushSupport() !== 'supported') return { ok: false, reason: 'unsupported' };
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return { ok: false, reason: 'denied' };
  try {
    const reg = await registration();
    const key = keyBytes(vapidPublicKey);
    let sub = await reg.pushManager.getSubscription();
    // A subscription made with another server key cannot be reused.
    const sameKey = sub?.options.applicationServerKey
      && new Uint8Array(sub.options.applicationServerKey).every((b, i) => b === key[i]);
    if (sub && !sameKey) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    return { ok: true, subscription: sub.toJSON() };
  } catch (err) {
    console.error('[Remnus] push subscribe failed:', err);
    return { ok: false, reason: 'failed' };
  }
}

/** Unsubscribes this browser; answers the endpoint that was dropped, if any. */
export async function disablePush(): Promise<string | null> {
  const sub = await currentPushSubscription();
  if (!sub) return null;
  const endpoint = sub.endpoint;
  await sub.unsubscribe().catch(() => {});
  return endpoint;
}

export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Fired when a reminder rule changes, so the desktop poller re-checks at once. */
export const REMINDERS_CHANGED_EVENT = 'remnus:reminders-changed';

/**
 * Before signing out: stop this browser receiving the person's reminders. Unsubscribing
 * at the push service is what matters (nothing can reach the browser after it, and the
 * server row then answers 410 and is dropped on the next send); the row is also deleted
 * now while the session still exists. Never throws and never holds sign-out up for long.
 */
export async function dropPushBeforeSignOut(removeOnServer: (endpoint: string) => Promise<void>): Promise<void> {
  const work = (async () => {
    const endpoint = await disablePush();
    if (endpoint) await removeOnServer(endpoint);
  })().catch(() => {});
  await Promise.race([work, new Promise((resolve) => setTimeout(resolve, 2500))]);
}
