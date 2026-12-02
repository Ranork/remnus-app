import type { Metadata } from 'next';
import { Analytics } from '@vercel/analytics/next';
import { auth } from '@/auth';
import { cookies, headers } from 'next/headers';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { routing } from '@/i18n/routing';
import { CLIENT_NAMESPACES } from '@/i18n/clientNamespaces';
import { pickClientMessages } from '@/i18n/pickClientMessages';
import { PostHogProvider } from '@/components/providers/PostHogProvider';
import PostHogPageView from '@/components/providers/PostHogPageView';
import PostHogIdentify from '@/components/providers/PostHogIdentify';
import AttributionCapture from '@/components/providers/AttributionCapture';
import PendingGiftToast from '@/components/providers/PendingGiftToast';
import { ConsentProvider } from '@/components/providers/ConsentContext';
import CookieConsentBanner from '@/components/features/CookieConsentBanner';
import PwaInstallCapture from '@/components/providers/PwaInstallCapture';
import DesktopOpenCatcher from '@/components/features/DesktopOpenCatcher';
import { CONSENT_COOKIE, isConsentRequired, parseConsent } from '@/lib/consent';
import { METADATA_BASE_URL, DEFAULT_OG_IMAGE, DEFAULT_TWITTER_IMAGE } from '@/lib/metadata';
import { manifestHref } from '@/lib/pwa/manifest';

const baseMetadata: Metadata = {
  metadataBase: new URL(METADATA_BASE_URL),
  title: {
    default: 'Remnus',
    template: '%s | Remnus',
  },
  description: 'Remnus is the Human-Agent Collaborative Workspace — kanban boards, databases, and pages that Claude, Cursor, and any AI agent can read and write via MCP.',
  // Installed on an iPhone, the page runs under the status bar (white text on the
  // page): the shells pad by `env(safe-area-inset-top)` and paint that band
  // (`.safe-top` in globals.css; needs `viewportFit: 'cover'` in the root viewport).
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'Remnus',
  },
  icons: {
    icon: '/logo-square-dark.ico',
    shortcut: '/logo-square-dark.ico',
    apple: '/apple-touch-icon.png',
  },
  openGraph: {
    title: 'Remnus | Human-Agent Collaborative Workspace',
    description: 'Kanban boards, databases, and pages that Claude, Cursor, and any AI agent can read and write via MCP.',
    url: METADATA_BASE_URL,
    siteName: 'Remnus',
    images: [DEFAULT_OG_IMAGE],
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Remnus | Human-Agent Collaborative Workspace',
    description: 'Kanban boards, databases, and pages that Claude, Cursor, and any AI agent can read and write via MCP.',
    images: [DEFAULT_TWITTER_IMAGE],
  },
};

// The manifest speaks the page's language (its name, shortcut and screenshots), so its
// link carries the locale — the browser fetches it without cookies. /quick-add links
// its own (src/lib/pwa/manifest.ts).
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  return { ...baseMetadata, manifest: manifestHref(locale) };
}

// Locale-level layout: providers only (intl, PostHog, consent). It is shared by ALL
// routes under [locale] — marketing, public share pages, auth, and the in-app routes.
// The authenticated app shell (sidebar/tabs) lives in the (app) route group's layout so
// that crossing between a public share page and the app mounts/unmounts the shell
// correctly (a conditional in this shared layout would be preserved across navigation).
export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  if (!routing.locales.includes(locale as (typeof routing.locales)[number])) {
    notFound();
  }

  const [messages, session, headerStore, consentCookieStore] = await Promise.all([
    getMessages(),
    auth(),
    headers(),
    cookies(),
  ]);

  // Geo-aware cookie consent (server-resolved so the banner renders flash-free).
  const consentRequired = isConsentRequired(headerStore.get('x-vercel-ip-country'));
  const initialConsent = parseConsent(consentCookieStore.get(CONSENT_COOKIE)?.value);

  const sessionUser = session?.user ?? null;
  const isAdmin = sessionUser?.role === 'admin';

  return (
    <>
      <PostHogProvider consentRequired={consentRequired} initialConsent={initialConsent}>
        <PostHogPageView skip={isAdmin} />
        {sessionUser ? (
          <PostHogIdentify
            user={{
              id: sessionUser.id,
              name: sessionUser.name ?? null,
              email: sessionUser.email ?? null,
              role: sessionUser.role,
            }}
          />
        ) : (
          <AttributionCapture />
        )}
        {/* Only the namespaces every page's client code reads; route scopes add theirs with
            <ClientMessages> (V2 R9.1) instead of the whole catalogue riding on every refresh. */}
        <NextIntlClientProvider messages={pickClientMessages(messages, CLIENT_NAMESPACES.root)}>
          <ConsentProvider
            consentRequired={consentRequired}
            initialConsent={initialConsent}
            userRole={sessionUser?.role}
            userId={sessionUser?.id}
          >
            {children}
            <CookieConsentBanner />
            {/* useTranslations needs the provider above — AttributionCapture
                doesn't use i18n so it stays outside, this does. */}
            {!sessionUser && <PendingGiftToast />}
          </ConsentProvider>
        </NextIntlClientProvider>
      </PostHogProvider>
      <PwaInstallCapture />
      {/* Desktop only: keeps a `remnus://open` link that arrives while signed out. */}
      <DesktopOpenCatcher />
      <Analytics />
    </>
  );
}
