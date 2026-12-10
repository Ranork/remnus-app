'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Bell, BellOff, BellRing } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { RadioCard, RadioCards } from '@/components/ui/radio-cards';
import { toast } from '@/components/ui/toast';
import { setMyCardReminder } from '@/lib/actions/reminders';
import { offsetLabel, offsetsFor, pickReminderColumn } from '@/lib/reminders/schedule';
import { currentPushSubscription, deviceTimeZone, REMINDERS_CHANGED_EVENT } from '@/lib/pwa/push';
import { desktopRemindersEnabled, isTauriShell } from '@/lib/pwa/desktopNotifications';

// A person's own reminder on ONE card (migration 0058), next to the calendar's bell that
// covers every card. Three kinds of choice: follow the calendar's reminder (no card row),
// off for this card (muted), or a time of its own. Two surfaces share the logic below:
// a bell on the card's page and a dialog from the calendar card's right-click menu.

export type CardReminderChoice = 'inherit' | 'off' | number;
export type CardReminderSetting = { columnId: string; offsetMinutes: number | null };
export type CardReminderState = {
  card: CardReminderSetting | null;
  /** The person's column rules on this database (the calendar bells). */
  rules: { columnId: string; offsetMinutes: number }[];
};

type SchemaColumn = { id: string; name?: string; type?: string };

async function deviceWillNotify(): Promise<boolean> {
  if (isTauriShell()) return desktopRemindersEnabled();
  return !!(await currentPushSubscription().catch(() => null));
}

export function choiceOf(card: CardReminderSetting | null | undefined): CardReminderChoice {
  if (!card) return 'inherit';
  return card.offsetMinutes ?? 'off';
}

function useCardReminder({
  databaseId,
  pageId,
  title,
  schema,
  state,
  preferredColumnId,
  onSaved,
}: {
  databaseId: string;
  pageId: string;
  title: string;
  schema: SchemaColumn[];
  state: CardReminderState;
  preferredColumnId?: string | null;
  onSaved?: (card: CardReminderSetting | null) => void;
}) {
  const t = useTranslations('Reminders');
  const [card, setCard] = useState<CardReminderSetting | null>(state.card);
  const [syncedFrom, setSyncedFrom] = useState(state.card);
  // A fresh read of the card (another tab, a reload) replaces the local choice.
  if (syncedFrom !== state.card) {
    setSyncedFrom(state.card);
    setCard(state.card);
  }
  const [saving, setSaving] = useState(false);

  const column = pickReminderColumn(schema, {
    cardColumnId: card?.columnId,
    ruleColumnIds: state.rules.map((r) => r.columnId),
    preferred: preferredColumnId,
  }) as SchemaColumn | null;
  const choice = choiceOf(card);
  const columnType = column?.type ?? 'date';

  // What "follow the calendar" means for this card right now.
  const inheritRule = state.rules.find((r) => r.columnId === column?.id) ?? state.rules[0];
  const inheritType = (schema.find((c) => c.id === inheritRule?.columnId)?.type) ?? columnType;
  const inheritLabel = inheritRule
    ? t('cardInheritWhen', { when: offsetLabel(t, inheritType, inheritRule.offsetMinutes) })
    : t('cardInheritNone');

  const reminds = typeof choice === 'number' || (choice === 'inherit' && !!inheritRule);
  const summary =
    typeof choice === 'number' ? offsetLabel(t, columnType, choice) : choice === 'off' ? t('cardOff') : inheritLabel;
  const name = title || t('untitled');

  async function choose(next: CardReminderChoice) {
    if (!column || saving || next === choice) return;
    const previous = card;
    const nextCard: CardReminderSetting | null =
      next === 'inherit' ? null : { columnId: column.id, offsetMinutes: next === 'off' ? null : next };
    setCard(nextCard);
    setSaving(true);
    try {
      await setMyCardReminder({ databaseId, pageId, columnId: column.id, choice: next, timezone: deviceTimeZone() });
      onSaved?.(nextCard);
      window.dispatchEvent(new Event(REMINDERS_CHANGED_EVENT));
      if (next === 'inherit') {
        toast({ title: t('cardInheritToast', { title: name }) });
      } else if (next === 'off') {
        toast({ title: t('cardMutedToast', { title: name }) });
      } else {
        const ready = await deviceWillNotify();
        toast({
          title: t('cardSavedToast', { title: name }),
          description: ready ? undefined : t('enableHint'),
          tone: 'success',
          timeout: ready ? undefined : 8000,
        });
      }
    } catch {
      setCard(previous);
      toast({ title: t('saveFailed'), tone: 'error' });
    } finally {
      setSaving(false);
    }
  }

  return { t, column, columnType, choice, inheritLabel, reminds, summary, choose, saving };
}

/** The card page's bell, beside the page's "⋯" menu. Renders nothing without a date column. */
export function CardReminderButton(props: {
  databaseId: string;
  pageId: string;
  title: string;
  schema: SchemaColumn[];
  state: CardReminderState;
  onSaved?: (card: CardReminderSetting | null) => void;
}) {
  const { t, column, columnType, choice, inheritLabel, reminds, summary, choose } = useCardReminder(props);
  if (!column) return null;
  const label = choice === 'inherit' ? t('cardMenuTitle') : t('cardButtonOn', { when: summary });
  const Icon = choice === 'off' ? BellOff : reminds ? BellRing : Bell;

  return (
    <DropdownMenu>
      <Tooltip content={label}>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              aria-label={label}
              className="data-popup-open:bg-hover data-popup-open:text-fg"
            />
          }
        >
          <Icon className={typeof choice === 'number' ? 'text-signal-text' : undefined} />
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-72">
        {/* A GroupLabel must sit inside a Menu.Group — Base UI throws when the menu opens otherwise. */}
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t('cardMenuTitle')}</DropdownMenuLabel>
          <DropdownMenuCheckboxItem checked={choice === 'inherit'} closeOnClick onCheckedChange={() => choose('inherit')}>
            <span className="flex min-w-0 flex-col">
              <span>{t('cardInherit')}</span>
              <span className="text-xs text-fg-3">{inheritLabel}</span>
            </span>
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem checked={choice === 'off'} closeOnClick onCheckedChange={() => choose('off')}>
            {t('cardOff')}
          </DropdownMenuCheckboxItem>
          {offsetsFor(columnType).map((minutes) => (
            <DropdownMenuCheckboxItem
              key={minutes}
              checked={choice === minutes}
              closeOnClick
              onCheckedChange={() => choose(minutes)}
            >
              {offsetLabel(t, columnType, minutes)}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <p className="px-2.5 pt-1 pb-1.5 text-xs leading-relaxed text-fg-3">
          {t('cardColumnHint', { column: column.name || t('untitled') })} {t('menuHint')}
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The same choice as a dialog, opened from a calendar card's right-click menu. */
export function CardReminderDialog({
  onClose,
  ...props
}: {
  databaseId: string;
  pageId: string;
  title: string;
  schema: SchemaColumn[];
  state: CardReminderState;
  preferredColumnId?: string | null;
  onSaved?: (card: CardReminderSetting | null) => void;
  onClose: () => void;
}) {
  const { t, column, columnType, choice, inheritLabel, choose, saving } = useCardReminder(props);
  if (!column) return null;
  const value = typeof choice === 'number' ? String(choice) : choice;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t('cardDialogTitle', { title: props.title || t('untitled') })}</DialogTitle>
          <DialogDescription>
            {t('cardDialogDescription')} {t('cardColumnHint', { column: column.name || t('untitled') })}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <RadioCards<string>
            value={value}
            aria-label={t('cardMenuTitle')}
            disabled={saving}
            onValueChange={(v) => {
              const next: CardReminderChoice = v === 'inherit' || v === 'off' ? v : Number(v);
              choose(next).then(onClose);
            }}
          >
            <RadioCard size="sm" value="inherit" title={t('cardInherit')} description={inheritLabel} />
            <RadioCard size="sm" value="off" title={t('cardOff')} />
            {offsetsFor(columnType).map((minutes) => (
              <RadioCard key={minutes} size="sm" value={String(minutes)} title={offsetLabel(t, columnType, minutes)} />
            ))}
          </RadioCards>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
