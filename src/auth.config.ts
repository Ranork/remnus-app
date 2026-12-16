import type { NextAuthConfig } from 'next-auth';
import Google from 'next-auth/providers/google';
import GitHub from 'next-auth/providers/github';

// Edge-compatible auth config (no DB imports — safe for middleware)
export const authConfig: NextAuthConfig = {
  providers: [
    Google({
      allowDangerousEmailAccountLinking: true,
      // Force the Google account chooser on every sign-in. Without this, Google
      // can silently re-authenticate the last active account — so a user who
      // logs out and tries to switch accounts gets signed back in as the old one.
      authorization: { params: { prompt: 'select_account' } },
    }),
    GitHub({ allowDangerousEmailAccountLinking: true }),
  ],
  pages: {
    signIn: '/login',
  },
  callbacks: {
    // Where sign-in and sign-out may send the browser afterwards: a path on this site
    // or a URL on this exact origin, nothing else (V2 R10.5). Auth.js does the same by
    // default; spelled out so a library change cannot turn `callbackUrl` into an open
    // redirect. Every caller passes a relative path (`/app`, `/install?…`,
    // `/api/auth/client-bridge?…`), so this never narrows a real flow.
    redirect({ url, baseUrl }) {
      if (url.startsWith('/') && !url.startsWith('//') && !url.startsWith('/\\')) return `${baseUrl}${url}`;
      try {
        if (new URL(url).origin === new URL(baseUrl).origin) return url;
      } catch {
        // not a URL: fall through to the site root
      }
      return baseUrl;
    },
    authorized({ auth, request: { nextUrl } }) {
      const isLoggedIn = !!auth?.user;
      const path = nextUrl.pathname;

      // Strip locale prefix (e.g. /en/login → /login) so auth checks work
      // regardless of whether next-intl has already rewritten the path.
      const cleanPath = path.replace(/^\/[a-z]{2}(\/|$)/, '/');

      const isAuthRoute = cleanPath.startsWith('/login');
      const isClientLogin = cleanPath.startsWith('/client-login');
      const isApiAuth = cleanPath.startsWith('/api/auth');
      const isPublicAsset =
        /\.(png|ico|svg|jpg|jpeg|webp|woff2?)$/.test(path) ||
        // PWA files fetched cookie-less by the browser — must never redirect to /login.
        // The web manifests are routes (src/lib/pwa/manifest.ts): /manifest.webmanifest,
        // /quick-add.webmanifest, and /manifest.json rewritten to the first.
        path === '/manifest.json' || /^\/[^/]+\.webmanifest$/.test(path) ||
        path === '/sw.js' || path.startsWith('/workbox-') ||
        // The reminder push worker (public/remnus-sw.js) — registered and updated cookie-less.
        path === '/remnus-sw.js' ||
        // llms.txt — fetched cookie-less by AI crawlers/agents (rewritten to /api/llms).
        path === '/llms.txt' ||
        // Raw wiki markdown (/wiki/<slug>.md, /wiki.md) — agents fetch it cookie-less
        // with curl (rewritten to /api/wiki-md).
        /^\/wiki(\/[^?#]+)?\.md$/.test(path);
      const isRootRoute = cleanPath === '/' || cleanPath === '/share';
      const isPublicMarketingRoute = cleanPath.startsWith('/pricing') || cleanPath.startsWith('/contact') || cleanPath.startsWith('/download') || cleanPath.startsWith('/share/') || cleanPath.startsWith('/security') || cleanPath.startsWith('/brand') || cleanPath.startsWith('/wiki') || cleanPath.startsWith('/docs') || cleanPath.startsWith('/landing-next') || cleanPath.startsWith('/landing-v3') || cleanPath.startsWith('/landing-old');
      const isMcpRoute = cleanPath.startsWith('/api/mcp');
      const isTauriEntry = cleanPath.startsWith('/tauri-app');
      const isClientActivate = cleanPath.startsWith('/api/auth/client-activate');
      const isOAuthApi = cleanPath.startsWith('/api/oauth');
      const isWellKnown = cleanPath.startsWith('/.well-known');
      const isOAuthPage = cleanPath.startsWith('/oauth/');
      // `remnus init` waits on this from a terminal, with no cookies to send. Only the
      // poll is public — the /install page itself stays behind the session check so an
      // unauthenticated visit gets the normal login-then-return redirect.
      const isInstallPoll = cleanPath.startsWith('/api/install/poll');
      // Project windows: `npx remnus open` asks for a sign-in ticket from a terminal, and the
      // window redeems it before it has any session. Both authenticate themselves (bearer
      // token / single-use ticket), so middleware only has to let them through.
      const isProjectWindowApi = cleanPath.startsWith('/api/window/');
      const isStripeWebhook = cleanPath.startsWith('/api/webhooks/stripe');
      const isInvite = cleanPath.startsWith('/invite/');
      // Prospect Invites (outreach gift-signup links) — distinct route from
      // /invite/, same public-then-branches-on-session pattern.
      const isProspectWelcome = cleanPath.startsWith('/welcome/');
      const isHealthCheck = cleanPath.startsWith('/api/health');
      // Asset download proxy: the desktop app opens downloads in the system
      // browser (so its download UI + "show in folder" work), and that browser
      // doesn't share the WebView's cookie jar — the request arrives cookie-less
      // carrying a short-lived HMAC signature instead. The route itself requires
      // that signature (or a session) and still only proxies Cloudinary hosts, so
      // middleware just has to let it reach the route.
      const isDownloadProxy = cleanPath.startsWith('/api/upload/download');
      // Mailing: unsubscribe links arrive cookie-less from email clients; the
      // cron + SES/SNS webhook authenticate via their own secrets/signatures.
      const isMailingPublic =
        cleanPath.startsWith('/unsubscribe') ||
        cleanPath.startsWith('/api/unsubscribe') ||
        cleanPath.startsWith('/api/cron') ||
        cleanPath.startsWith('/api/webhooks/ses');
      // Quick add (home-screen capture + the Android share target): the page checks the
      // session itself so that, signed out, it can keep what was shared on the device
      // before sending the visitor to sign in — a long shared text would not survive the
      // trip as a `callbackUrl` query (Auth.js keeps it in a 4 KB cookie for OAuth).
      const isQuickAdd = cleanPath === '/quick-add';
      // Desktop widget windows: signed out, the page says so and offers the main window —
      // a sign-in screen squeezed into a 360-pixel widget would be a dead end.
      const isDesktopWidget = cleanPath.startsWith('/widget/');
      if (isApiAuth || isMcpRoute || isPublicAsset || isTauriEntry || isClientActivate || isOAuthApi || isWellKnown || isOAuthPage || isInstallPoll || isProjectWindowApi || isStripeWebhook || isInvite || isProspectWelcome || isHealthCheck || isDownloadProxy || isMailingPublic || isQuickAdd || isDesktopWidget) return true;

      // Public marketing pages (pricing, contact) are always accessible
      if (isPublicMarketingRoute) return true;

      // Root URL: always public — logged-in users can visit the landing page
      if (isRootRoute) return true;

      // /client-login: if user is already logged in, skip the login UI and go straight to bridge
      if (isClientLogin) {
        if (isLoggedIn) {
          const deviceId = nextUrl.searchParams.get('device_id');
          if (deviceId) {
            return Response.redirect(new URL(`/api/auth/client-bridge?device_id=${encodeURIComponent(deviceId)}`, nextUrl));
          }
          return Response.redirect(new URL('/app', nextUrl));
        }
        return true;
      }

      if (isAuthRoute) {
        // Logged-in users visiting /login are sent to the app
        if (isLoggedIn) return Response.redirect(new URL('/app', nextUrl));
        return true;
      }

      if (!isLoggedIn) return false; // triggers redirect to /login
      return true;
    },
  },
};
