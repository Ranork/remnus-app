import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { getSessionAllowingWorkspaceLock } from '@/lib/auth/session';
import { lockClaimsOf } from '@/lib/auth/workspaceLock';
import { listQuickAddTargets } from '@/lib/services/quickAdd';
import { manifestHref } from '@/lib/pwa/manifest';
import QuickAddForm from './QuickAddForm';
import QuickAddSignedOut from './QuickAddSignedOut';

// Quick add (Mobile PWA phase 2): catch an idea in a few taps from the home screen, or
// receive a link from the Android share sheet (`share_target` → ?title&text&url). No app
// shell — one box, one database picker, one button. Its own manifest and Apple icon make
// "Add to Home Screen" here a second icon that opens straight onto this page.
//
// Public in the middleware (auth.config.ts `isQuickAdd`): signed out, the page keeps what
// was shared on the device first and only then sends the visitor to sign in and back.

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'QuickAdd' });
  return {
    title: t('pageTitle'),
    manifest: manifestHref(locale, 'quick-add'),
    appleWebApp: { capable: true, statusBarStyle: 'black-translucent', title: t('manifestQuickAddShortName') },
    icons: {
      icon: '/logo-square-dark.ico',
      shortcut: '/logo-square-dark.ico',
      apple: '/icons/quick-add-apple-touch.png',
    },
    robots: { index: false, follow: false },
  };
}

function param(value: string | string[] | undefined): string | null {
  const one = Array.isArray(value) ? value[0] : value;
  return one && one.trim() ? one : null;
}

export default async function QuickAddPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const shared = { title: param(sp.title), text: param(sp.text), url: param(sp.url) };

  const session = await getSessionAllowingWorkspaceLock();
  if (!session?.user?.id) return <QuickAddSignedOut shared={shared} />;

  // A project window reaches only its own workspace (as everywhere in the app).
  const lockedTo = lockClaimsOf(session.user).workspaceLock ?? null;
  const [targets, cookieStore] = await Promise.all([listQuickAddTargets(session.user.id, lockedTo), cookies()]);

  return (
    <QuickAddForm
      targets={targets}
      shared={shared}
      activeWorkspaceId={lockedTo ?? cookieStore.get('remnus_workspace_id')?.value ?? null}
    />
  );
}
