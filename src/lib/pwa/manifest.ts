import type { MetadataRoute } from 'next';
import { getTranslations } from 'next-intl/server';
import { routing, type Locale } from '@/i18n/routing';

// The web app manifests, in the visitor's language (Mobile PWA phase 2, 2026-12-02).
//
// Two installable apps share one origin:
//  - the app (`/manifest.webmanifest`): opens straight into the workspace (`/app`, not the
//    marketing landing), offers "Quick add" as its long-press shortcut and receives links
//    from the Android share sheet (`share_target` → `/quick-add?title&text&url`);
//  - Quick add (`/quick-add.webmanifest`): its own home-screen icon that opens the capture
//    page, scoped to it so it never claims the app's links.
//
// Both are route handlers outside `[locale]`, fetched by the browser WITHOUT cookies, so
// the page puts the locale in the link (`?locale=tr`) and the path bypasses the proxy and
// the auth check (proxy.ts matcher + auth.config.ts `isPublicAsset`). `/manifest.json`
// (the old static file) is rewritten here for installs that still point at it.

const DESK = '#111316';

export const QUICK_ADD_PATH = '/quick-add';

export function resolveManifestLocale(requested: string | null, acceptLanguage: string | null): Locale {
  const isLocale = (value: string): value is Locale => (routing.locales as readonly string[]).includes(value);
  if (requested && isLocale(requested)) return requested;
  for (const part of (acceptLanguage ?? '').split(',')) {
    const primary = part.split(';')[0].trim().toLowerCase().split('-')[0];
    if (primary && isLocale(primary)) return primary;
  }
  return routing.defaultLocale;
}

/** The `<link rel="manifest">` href for a page rendered in `locale`. */
export function manifestHref(locale: string, app: 'app' | 'quick-add' = 'app'): string {
  return `/${app === 'quick-add' ? 'quick-add' : 'manifest'}.webmanifest?locale=${encodeURIComponent(locale)}`;
}

const APP_ICONS: MetadataRoute.Manifest['icons'] = [
  { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: '/icons/icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
  { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
];

const QUICK_ADD_ICONS: MetadataRoute.Manifest['icons'] = [
  { src: '/icons/quick-add-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: '/icons/quick-add-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: '/icons/quick-add-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
  { src: '/icons/quick-add-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
];

export async function buildAppManifest(locale: Locale): Promise<MetadataRoute.Manifest> {
  const t = await getTranslations({ locale, namespace: 'QuickAdd' });
  return {
    id: '/',
    name: 'Remnus',
    short_name: 'Remnus',
    description: t('manifestAppDescription'),
    // Straight into the workspace: `/` is the marketing landing, one more tap and page load
    // on every launch. Signed out, `/app` goes to the sign-in page and back.
    start_url: '/app',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait-primary',
    background_color: DESK,
    theme_color: DESK,
    lang: locale,
    dir: 'ltr',
    categories: ['productivity', 'utilities'],
    icons: APP_ICONS,
    screenshots: [
      { src: '/screenshots/mobile-board.png', sizes: '390x844', type: 'image/png', form_factor: 'narrow', label: t('manifestShotBoard') },
      { src: '/screenshots/mobile-page.png', sizes: '390x844', type: 'image/png', form_factor: 'narrow', label: t('manifestShotPage') },
      { src: '/screenshots/desktop-board.png', sizes: '1280x800', type: 'image/png', form_factor: 'wide', label: t('manifestShotDesktop') },
    ],
    shortcuts: [
      {
        name: t('manifestQuickAddShortName'),
        short_name: t('manifestQuickAddShortName'),
        description: t('manifestQuickAddDescription'),
        url: QUICK_ADD_PATH,
        icons: [{ src: '/icons/quick-add-192.png', sizes: '192x192', type: 'image/png' }],
      },
    ],
    // Android: "Share → Remnus" from Instagram, TikTok, YouTube or the browser opens the
    // quick-add page already filled in.
    share_target: {
      action: QUICK_ADD_PATH,
      method: 'GET',
      params: { title: 'title', text: 'text', url: 'url' },
    },
  };
}

export async function buildQuickAddManifest(locale: Locale): Promise<MetadataRoute.Manifest> {
  const t = await getTranslations({ locale, namespace: 'QuickAdd' });
  return {
    id: QUICK_ADD_PATH,
    name: t('manifestQuickAddName'),
    short_name: t('manifestQuickAddShortName'),
    description: t('manifestQuickAddDescription'),
    start_url: QUICK_ADD_PATH,
    scope: QUICK_ADD_PATH,
    display: 'standalone',
    orientation: 'portrait-primary',
    background_color: DESK,
    theme_color: DESK,
    lang: locale,
    dir: 'ltr',
    categories: ['productivity', 'utilities'],
    icons: QUICK_ADD_ICONS,
  };
}

export function manifestResponse(manifest: MetadataRoute.Manifest): Response {
  return new Response(JSON.stringify(manifest), {
    headers: {
      'Content-Type': 'application/manifest+json; charset=utf-8',
      // Short: a new deploy's manifest (name, shortcut, share target) should reach
      // installed apps soon; the browser re-checks it on its own schedule anyway.
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
