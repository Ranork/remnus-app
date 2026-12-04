/** Holds the desktop app's sign-in id in the app's own webview, so the sign-in it
 *  started is the only one it will finish (V2 R10.2). The token the browser mints is
 *  stamped with the same id, and `/api/auth/client-activate` redeems it only with this
 *  cookie present: a token from someone else's sign-in — say, in a crafted
 *  `remnus://auth` link — no longer logs this app into their account. */
export const DESKTOP_LOGIN_COOKIE = 'remnus_desktop_login';

/** Set in the webview when the desktop app opens the browser to sign in. Outlives the
 *  login screen's 10-minute wait a little and is sent only to the activation endpoint. */
export function rememberDesktopLogin(deviceId: string) {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${DESKTOP_LOGIN_COOKIE}=${encodeURIComponent(deviceId)}; Path=/api/auth/client-activate; Max-Age=900; SameSite=Lax${secure}`;
}

function safeOrigin(value: string | undefined) {
  if (!value?.trim()) return null;

  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.origin === 'null') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function isLocalOrigin(origin: string) {
  const { hostname } = new URL(origin);
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}

export function getDesktopLoginOrigin(
  currentOrigin: string,
  configuredOrigin = process.env.NEXT_PUBLIC_APP_URL,
) {
  const normalizedCurrentOrigin = safeOrigin(currentOrigin) ?? 'https://remnus.com';

  if (isLocalOrigin(normalizedCurrentOrigin)) {
    return normalizedCurrentOrigin;
  }

  const normalizedConfiguredOrigin = safeOrigin(configuredOrigin);
  if (normalizedConfiguredOrigin) return normalizedConfiguredOrigin;

  return normalizedCurrentOrigin;
}

export function getDesktopLoginUrl(
  deviceId: string,
  currentOrigin: string,
  configuredOrigin = process.env.NEXT_PUBLIC_APP_URL,
) {
  const origin = getDesktopLoginOrigin(currentOrigin, configuredOrigin);
  return `${origin}/client-login?device_id=${encodeURIComponent(deviceId)}`;
}
