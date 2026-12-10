'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Bell, BellOff, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { SettingsList, SettingsPage, SettingsRow, SettingsSection } from '@/components/ui/settings';
import {
  getNotificationSettings,
  removeMyCardReminder,
  removeMyPushSubscription,
  removeMyReminder,
  saveMyPushSubscription,
  sendMyTestPush,
  type NotificationSettings,
} from '@/lib/actions/reminders';
import { offsetLabel } from '@/lib/reminders/schedule';
import {
  currentPushSubscription,
  deviceTimeZone,
  disablePush,
  enablePush,
  notificationPermission,
  pushSupport,
  REMINDERS_CHANGED_EVENT,
  type PushSupport,
} from '@/lib/pwa/push';
import {
  desktopRemindersEnabled,
  ensureDesktopPermission,
  isTauriShell,
  setDesktopRemindersEnabled,
  showDesktopNotification,
} from '@/lib/pwa/desktopNotifications';

type DeviceState =
  | { kind: 'loading' }
  | { kind: 'desktop'; on: boolean }
  | { kind: 'web'; support: PushSupport; on: boolean; blocked: boolean };

/**
 * Settings → Notifications: turn reminders on for this device (Web Push in a browser or
 * installed PWA, system notifications in the desktop app), send a test, and see or remove
 * the person's reminders. Reminders themselves are set from a calendar's bell.
 */
export default function NotificationsTab() {
  const t = useTranslations('Reminders');
  const locale = useLocale();
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [device, setDevice] = useState<DeviceState>({ kind: 'loading' });
  const [busy, setBusy] = useState<null | 'toggle' | 'test'>(null);

  const load = useCallback(async () => {
    if (isTauriShell()) {
      setDevice({ kind: 'desktop', on: desktopRemindersEnabled() });
      const s = await getNotificationSettings({ timezone: deviceTimeZone() }).catch(() => null);
      setSettings(s);
      return;
    }
    const support = pushSupport();
    const sub = support === 'supported' ? await currentPushSubscription().catch(() => null) : null;
    const s = await getNotificationSettings({ endpoint: sub?.endpoint ?? null, timezone: deviceTimeZone() }).catch(() => null);
    setSettings(s);
    setDevice({
      kind: 'web',
      support,
      on: !!sub && !!s?.subscribed,
      blocked: notificationPermission() === 'denied',
    });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function toggleWeb(on: boolean) {
    if (!settings?.vapidPublicKey) return;
    setBusy('toggle');
    try {
      if (on) {
        const result = await enablePush(settings.vapidPublicKey);
        if (!result.ok) {
          if (result.reason === 'denied') setDevice((d) => (d.kind === 'web' ? { ...d, blocked: notificationPermission() === 'denied' } : d));
          else toast({ title: t('enableFailed'), tone: 'error' });
          return;
        }
        const sub = result.subscription;
        const saved = await saveMyPushSubscription({
          endpoint: sub.endpoint ?? '',
          keys: { p256dh: sub.keys?.p256dh ?? '', auth: sub.keys?.auth ?? '' },
          locale,
          timezone: deviceTimeZone(),
        });
        if (!saved.ok) {
          toast({ title: t('enableFailed'), tone: 'error' });
          return;
        }
      } else {
        const endpoint = await disablePush();
        if (endpoint) await removeMyPushSubscription(endpoint);
      }
      await load();
    } catch {
      toast({ title: t('enableFailed'), tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  async function toggleDesktop(on: boolean) {
    setBusy('toggle');
    try {
      if (on) await ensureDesktopPermission();
      setDesktopRemindersEnabled(on);
      setDevice({ kind: 'desktop', on });
      window.dispatchEvent(new Event(REMINDERS_CHANGED_EVENT));
    } finally {
      setBusy(null);
    }
  }

  async function sendTest() {
    setBusy('test');
    try {
      if (device.kind === 'desktop') {
        await ensureDesktopPermission();
        const ok = await showDesktopNotification(t('testTitle'), t('testBody'));
        if (!ok) toast({ title: t('testFailed'), tone: 'error' });
        return;
      }
      const { sent } = await sendMyTestPush();
      toast(sent > 0 ? { title: t('testSent'), tone: 'success' } : { title: t('testFailed'), tone: 'error' });
    } catch {
      toast({ title: t('testFailed'), tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  async function removeRule(id: string) {
    setSettings((s) => (s ? { ...s, rules: s.rules.filter((r) => r.id !== id) } : s));
    await removeMyReminder(id).catch(() => load());
    window.dispatchEvent(new Event(REMINDERS_CHANGED_EVENT));
  }

  async function removeCard(id: string) {
    setSettings((s) => (s ? { ...s, cards: s.cards.filter((c) => c.id !== id) } : s));
    await removeMyCardReminder(id).catch(() => load());
    window.dispatchEvent(new Event(REMINDERS_CHANGED_EVENT));
  }

  const hasAny = !!settings && (settings.rules.length > 0 || settings.cards.length > 0);

  const deviceOn = (device.kind === 'desktop' || device.kind === 'web') && device.on;

  let deviceNote: string | null = null;
  let canToggle = false;
  if (device.kind === 'desktop') {
    canToggle = true;
  } else if (device.kind === 'web') {
    if (device.support === 'ios-needs-install') deviceNote = t('iosHint');
    else if (device.support === 'unsupported') deviceNote = t('unsupported');
    else if (settings && !settings.vapidPublicKey) deviceNote = t('notConfigured');
    else if (device.blocked) deviceNote = t('blocked');
    else canToggle = !!settings;
  }

  return (
    <SettingsPage>
      <SettingsSection
        title={t('deviceTitle')}
        description={device.kind === 'desktop' ? t('deviceHintDesktop') : t('deviceHintWeb')}
      >
        <SettingsList>
          <SettingsRow
            label={t('deviceLabel')}
            hint={deviceNote ?? (device.kind === 'loading' ? undefined : deviceOn ? t('statusOn') : t('statusOff'))}
          >
            {deviceOn && (
              <Button size="sm" onClick={sendTest} loading={busy === 'test'} disabled={busy !== null}>
                {t('sendTest')}
              </Button>
            )}
            {canToggle && (
              <Button
                size="sm"
                variant={deviceOn ? 'secondary' : 'primary'}
                loading={busy === 'toggle'}
                disabled={busy !== null}
                onClick={() => (device.kind === 'desktop' ? toggleDesktop(!deviceOn) : toggleWeb(!deviceOn))}
              >
                {deviceOn ? t('turnOff') : t('turnOn')}
              </Button>
            )}
          </SettingsRow>
        </SettingsList>
        {device.kind === 'web' && device.support === 'supported' && (
          <p className="text-xs leading-relaxed text-fg-3">{t('iosHint')}</p>
        )}
      </SettingsSection>

      <SettingsSection title={t('rulesTitle')} description={t('rulesHint')}>
        {settings && !hasAny && <p className="text-ui text-fg-3">{t('rulesEmpty')}</p>}
        {hasAny && (
          <SettingsList>
            {settings.rules.map((rule) => (
              <SettingsRow
                key={rule.id}
                label={
                  <span className="flex min-w-0 items-center gap-2">
                    <Bell size={14} className="shrink-0 text-fg-3" aria-hidden />
                    <span className="truncate">{rule.databaseName}</span>
                  </span>
                }
                hint={`${t('ruleWhere', { workspace: rule.workspaceName, column: rule.columnName })}. ${offsetLabel(t, rule.columnType, rule.offsetMinutes)}.`}
              >
                <Button size="sm" variant="ghost" onClick={() => removeRule(rule.id)}>
                  <X />
                  {t('remove')}
                </Button>
              </SettingsRow>
            ))}
            {settings.cards.map((card) => (
              <SettingsRow
                key={card.id}
                label={
                  <span className="flex min-w-0 items-center gap-2">
                    {card.offsetMinutes === null
                      ? <BellOff size={14} className="shrink-0 text-fg-3" aria-hidden />
                      : <Bell size={14} className="shrink-0 text-fg-3" aria-hidden />}
                    <span className="truncate">{card.pageTitle || t('untitled')}</span>
                  </span>
                }
                hint={`${t('cardWhere', { database: card.databaseName, workspace: card.workspaceName, column: card.columnName })}. ${
                  card.offsetMinutes === null ? t('cardOff') : offsetLabel(t, card.columnType, card.offsetMinutes)
                }.`}
              >
                <Button size="sm" variant="ghost" onClick={() => removeCard(card.id)}>
                  <X />
                  {t('remove')}
                </Button>
              </SettingsRow>
            ))}
          </SettingsList>
        )}
      </SettingsSection>
    </SettingsPage>
  );
}
