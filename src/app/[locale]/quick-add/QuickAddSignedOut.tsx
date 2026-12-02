'use client';
import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import Link from '@/components/ui/link';
import { buttonVariants } from '@/components/ui/button';
import { AuthCard, AuthScreen } from '@/components/features/auth/AuthScreen';
import { composeShared } from '@/lib/quickAddText';
import { mergeShared, readDraft, writeDraft } from '@/lib/quickAddStore';

const LOGIN_HREF = `/login?callbackUrl=${encodeURIComponent('/quick-add')}`;

/**
 * Quick add while signed out: whatever the share sheet sent is put in the device's draft
 * first, then the visitor goes to sign in and comes back to an empty URL — the text waits
 * on the device, not in a `callbackUrl` that a long share would not survive.
 */
export default function QuickAddSignedOut({
  shared,
}: {
  shared: { title: string | null; text: string | null; url: string | null };
}) {
  const t = useTranslations('QuickAdd');

  useEffect(() => {
    const composed = composeShared(shared);
    if (composed.trim()) {
      const draft = readDraft();
      writeDraft({ ...draft, text: mergeShared(draft.text, composed) });
    }
    window.location.replace(LOGIN_HREF);
  }, [shared]);

  return (
    <AuthScreen>
      <AuthCard title={t('heading')} description={t('signingIn')}>
        <Link href={LOGIN_HREF} className={buttonVariants({ variant: 'primary', size: 'lg', className: 'w-full' })}>
          {t('signIn')}
        </Link>
      </AuthCard>
    </AuthScreen>
  );
}
