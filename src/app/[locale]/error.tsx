'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { AlertTriangle, WifiOff } from 'lucide-react';
import { isConnectionError, recoverConnection } from '@/lib/connectionRecovery';
import { reportClientError } from '@/lib/reportClientError';

/**
 * Error boundary for everything under `[locale]` (marketing, share, auth, and
 * the in-app routes). Renders inside `[locale]/layout` so providers — including
 * `NextIntlClientProvider` and PostHog — are available, which lets it both
 * localize the recovery UI and report the crash. A render error here degrades to
 * this branded panel instead of nuking the whole app to the bare browser screen.
 *
 * A dropped connection ends up here too (the page's data stops halfway). That is not a
 * crash: it says so, and asks for the page again by itself (`connectionRecovery.ts`).
 *
 * Recovery goes through `retry()`, which fetches the page's data again. `reset()` only
 * renders what is already there, so it would throw the same error once more.
 */
export default function LocaleError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const t = useTranslations('Errors');
  const router = useRouter();
  const lostConnection = isConnectionError(error);
  const [gaveUpOn, setGaveUpOn] = useState<unknown>(null);
  const reconnecting = lostConnection && gaveUpOn !== error;
  const retried = useRef(false);

  useEffect(() => {
    reportClientError(error, { boundary: 'locale', connection: lostConnection });
  }, [error, lostConnection]);

  useEffect(() => {
    if (!reconnecting) return;
    return recoverConnection({
      retry: () => {
        retried.current = true;
        retry();
      },
      giveUp: () => setGaveUpOn(error),
    });
  }, [error, reconnecting, retry]);

  // Tries used up: the browser still says when the network is back.
  useEffect(() => {
    if (!lostConnection || reconnecting) return;
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [lostConnection, reconnecting, retry]);

  // Back on the page. The lost request may have been a save, and nothing else would say so.
  useEffect(
    () => () => {
      if (!retried.current) return;
      retried.current = false;
      const notice = { title: t('connectionRestored'), description: t('connectionRestoredBody') };
      // Loaded here because this boundary ships with every public page too. It also lets the
      // page's <Toaster />, which mounts in this same commit, start listening first.
      void import('@/components/ui/toast').then(({ toast }) => toast(notice)).catch(() => {});
    },
    [t],
  );

  const Icon = lostConnection ? WifiOff : AlertTriangle;

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center" role="status">
      <Icon className="mb-5 h-9 w-9 text-amber-500" strokeWidth={1.5} />
      <h1 className="text-2xl font-semibold text-neutral-50">{t(lostConnection ? 'connectionTitle' : 'crashTitle')}</h1>
      <p className="mt-2 max-w-md text-sm text-neutral-100/70">
        {t(reconnecting ? 'connectionRetrying' : lostConnection ? 'connectionBody' : 'crashBody')}
      </p>
      <div className="mt-6 flex items-center gap-3">
        <button
          onClick={() => retry()}
          className="rounded-md bg-neutral-50 px-4 py-2 text-sm font-medium text-neutral-950 transition-opacity hover:opacity-90"
        >
          {t('crashReload')}
        </button>
        <button
          onClick={() => router.back()}
          className="rounded-md border border-neutral-800 px-4 py-2 text-sm font-medium text-neutral-50 transition-colors hover:bg-neutral-800/40"
        >
          {t('crashBack')}
        </button>
      </div>
    </div>
  );
}
