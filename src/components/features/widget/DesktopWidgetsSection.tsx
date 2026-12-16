'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AppWindow, Eye, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Tooltip } from '@/components/ui/tooltip';
import { SettingsSection } from '@/components/ui/settings';
import { toast } from '@/components/ui/toast';
import { ConfirmDialog } from '@/components/features/ConfirmDialog';
import {
  createWidget,
  getAutostart,
  listWidgets,
  removeWidget,
  setAutostart,
  showWidgets,
  widgetsSupported,
  type WidgetInfo,
} from '@/lib/desktop/widgets';

/**
 * Settings › Desktop: the desktop widgets on this computer — add one, bring one back to
 * the front, remove one — and whether Remnus opens with the computer (which is what
 * brings them back after a restart). Hidden in a desktop app too old to have widgets.
 */
export default function DesktopWidgetsSection() {
  const t = useTranslations('Widgets');
  const [supported, setSupported] = useState(false);
  const [widgets, setWidgets] = useState<WidgetInfo[]>([]);
  const [autostart, setAutostartState] = useState<boolean | null>(null);
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<WidgetInfo | null>(null);

  const reload = useCallback(async () => {
    try {
      const [list, on] = await Promise.all([listWidgets(), getAutostart()]);
      setWidgets(list);
      setAutostartState(on);
    } catch {
      // The shell went away (quit) — keep what is shown.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void widgetsSupported().then((ok) => {
      if (cancelled || !ok) return;
      setSupported(true);
      void reload();
    });
    // A widget added or removed from its own window shows up when the settings get focus.
    const onFocus = () =>
      void widgetsSupported().then((ok) => {
        if (ok) void reload();
      });
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
    };
  }, [reload]);

  if (!supported) return null;

  const create = async () => {
    setCreating(true);
    try {
      const { autostartEnabled } = await createWidget();
      if (autostartEnabled) toast({ title: t('addedTitle'), description: t('addedAutostart'), tone: 'success' });
      await reload();
    } catch {
      toast({ title: t('addFailed'), tone: 'error' });
    } finally {
      setCreating(false);
    }
  };

  const toggleAutostart = async (on: boolean) => {
    setAutostartState(on);
    try {
      await setAutostart(on);
    } catch {
      setAutostartState(!on);
      toast({ title: t('saveFailed'), tone: 'error' });
    }
  };

  return (
    <SettingsSection title={t('section')} description={t('sectionDescription')}>
      {widgets.length === 0 ? (
        <p className="text-ui text-fg-3">{t('none')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-control bg-raised shadow-[inset_0_0_0_1px_var(--color-line)]">
          {widgets.map((w) => (
            <li key={w.id} className="flex min-w-0 items-center gap-2 py-1.5 pr-1.5 pl-3">
              <AppWindow className="size-4 shrink-0 text-fg-3" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-ui text-fg-2">{w.label || t('untitledWidget')}</span>
              {w.mode === 'top' && <Badge variant="outline">{t('placementBadgeTop')}</Badge>}
              <Tooltip content={t('show')}>
                <Button variant="ghost" size="icon-sm" aria-label={t('show')} onClick={() => void showWidgets(w.id).catch(() => {})}>
                  <Eye />
                </Button>
              </Tooltip>
              <Tooltip content={t('remove')}>
                <Button variant="ghost" size="icon-sm" aria-label={t('remove')} onClick={() => setRemoving(w)}>
                  <X />
                </Button>
              </Tooltip>
            </li>
          ))}
        </ul>
      )}
      <Button size="sm" className="self-start" onClick={create} loading={creating}>
        <Plus />
        {t('newWidget')}
      </Button>
      {autostart !== null && (
        <label className="flex cursor-pointer items-start gap-2.5 pt-1">
          <Checkbox checked={autostart} onCheckedChange={(on) => void toggleAutostart(on === true)} className="mt-0.5" />
          <span className="flex flex-col gap-0.5">
            <span className="text-ui text-fg">{t('autostart')}</span>
            <span className="text-xs text-fg-3">{t('autostartHint')}</span>
          </span>
        </label>
      )}

      {removing && (
        <ConfirmDialog
          title={t('removeTitle')}
          description={t('removeDescription')}
          confirmLabel={t('removeConfirm')}
          cancelLabel={t('cancel')}
          onConfirm={async () => {
            await removeWidget(removing.id);
            setRemoving(null);
            await reload();
          }}
          onCancel={() => setRemoving(null)}
        />
      )}
    </SettingsSection>
  );
}
