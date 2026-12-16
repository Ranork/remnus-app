'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from '@/components/ui/toast';
import { createWidget, widgetsSupported } from '@/lib/desktop/widgets';
import { useInWidget } from '@/lib/desktop/widgetHost';
import { widgetQuery, type WidgetTarget } from '@/lib/desktop/widgetTarget';

/** "Add to desktop" for a page, a database view or a dashboard; null where there are no widgets. */
export function usePinToDesktop(): ((target: WidgetTarget, label: string) => void) | null {
  const t = useTranslations('Widgets'); // i18n-client: Widgets.add*
  const inWidget = useInWidget();
  const [supported, setSupported] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void widgetsSupported().then((ok) => {
      if (!cancelled) setSupported(ok);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const pin = useCallback(
    async (target: WidgetTarget, label: string) => {
      try {
        const { autostartEnabled } = await createWidget(widgetQuery(target), label);
        toast({
          title: t('addedTitle'),
          description: autostartEnabled ? t('addedAutostart') : undefined,
          tone: 'success',
        });
      } catch {
        toast({ title: t('addFailed'), tone: 'error' });
      }
    },
    [t]
  );

  return supported && !inWidget ? pin : null;
}
