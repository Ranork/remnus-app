'use server';

import { and, eq } from 'drizzle-orm';
import { headers } from 'next/headers';
import { db } from '@/db';
import { databases, workspaceItems, workspaceMembers } from '@/db/schema';
import { getCurrentUser, getCurrentUserAllowingWorkspaceLock } from '@/lib/auth/session';
import { assertWorkspaceLockAllows } from '@/lib/auth/workspaceLock';
import { isAcceptablePushEndpoint, vapidKeysFromEnv } from '@/lib/push/webPush';
import { isValidTimeZone } from '@/lib/reminders/schedule';
import {
  deleteCardReminder,
  deleteCardReminderFor,
  deletePushSubscription,
  deleteReminderRule,
  deleteReminderRuleFor,
  getReminderRule,
  hasPushSubscription,
  listCardReminders,
  listReminderRules,
  savePushSubscription,
  sendTestPush,
  setCardReminder,
  updateReminderTimezone,
  upsertReminderRule,
  type CardReminderSummary,
  type ReminderRuleSummary,
} from '@/lib/services/reminders';

// Session-aware wrappers over `services/reminders.ts`.
//
// A reminder is the person's own setting, not workspace content: reading the database is
// enough to be reminded of it (a viewer can be). A project window may set reminders on
// its own workspace's calendars; the device subscription and the account-wide list stay
// with a normal session (`getCurrentUser` refuses a locked one).

/** Resolves the database's workspace and checks the caller may read it. */
async function assertCanReadDatabase(databaseId: string) {
  const user = await getCurrentUserAllowingWorkspaceLock();
  const [row] = await db
    .select({ workspaceId: workspaceItems.workspaceId })
    .from(databases)
    .innerJoin(workspaceItems, eq(databases.itemId, workspaceItems.id))
    .where(eq(databases.id, databaseId))
    .limit(1);
  if (!row) throw new Error('Database not found');
  await assertWorkspaceLockAllows(user, row.workspaceId);
  // Membership even for an admin: the cron only delivers to members, so a rule an admin
  // set on someone else's workspace would never fire.
  const [member] = await db
    .select({ id: workspaceMembers.id })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, row.workspaceId), eq(workspaceMembers.userId, user.id)))
    .limit(1);
  if (!member) throw new Error('Unauthorized: no access to this database');
  return user;
}

export async function getMyReminder(databaseId: string, columnId: string): Promise<{ offsetMinutes: number } | null> {
  const user = await assertCanReadDatabase(databaseId);
  const rule = await getReminderRule(user.id, databaseId, columnId);
  return rule ? { offsetMinutes: rule.offsetMinutes } : null;
}

/** Sets the person's reminder on a date column; `offsetMinutes: null` turns it off. */
export async function setMyReminder(input: {
  databaseId: string;
  columnId: string;
  offsetMinutes: number | null;
  timezone: string;
}): Promise<void> {
  const user = await assertCanReadDatabase(input.databaseId);
  if (input.offsetMinutes === null) {
    await deleteReminderRuleFor(user.id, input.databaseId, input.columnId);
    return;
  }
  if (!Number.isInteger(input.offsetMinutes)) throw new Error('Unsupported reminder time');
  const timezone = isValidTimeZone(input.timezone) ? input.timezone : 'UTC';
  await upsertReminderRule({ userId: user.id, databaseId: input.databaseId, columnId: input.columnId, offsetMinutes: input.offsetMinutes, timezone });
}

/**
 * Sets the person's reminder on ONE card. `choice`: 'inherit' removes it (the card follows
 * the calendar's reminder again), 'off' mutes the card, a number is minutes before.
 */
export async function setMyCardReminder(input: {
  databaseId: string;
  pageId: string;
  columnId: string;
  choice: 'inherit' | 'off' | number;
  timezone: string;
}): Promise<void> {
  const user = await assertCanReadDatabase(input.databaseId);
  if (typeof input.pageId !== 'string' || typeof input.columnId !== 'string') throw new Error('Card not found');
  if (input.choice === 'inherit') {
    await deleteCardReminderFor(user.id, input.pageId);
    return;
  }
  if (input.choice !== 'off' && !Number.isInteger(input.choice)) throw new Error('Unsupported reminder time');
  const timezone = isValidTimeZone(input.timezone) ? input.timezone : 'UTC';
  await setCardReminder({
    userId: user.id,
    databaseId: input.databaseId,
    pageId: input.pageId,
    columnId: input.columnId,
    offsetMinutes: input.choice === 'off' ? null : input.choice,
    timezone,
  });
}

export type NotificationSettings = {
  /** Null when the server has no VAPID keys: push cannot be offered at all. */
  vapidPublicKey: string | null;
  rules: ReminderRuleSummary[];
  cards: CardReminderSummary[];
  /** Whether this browser's subscription (if any) is registered to this person. */
  subscribed: boolean;
};

/** Everything the Notifications settings tab shows. `endpoint` = this browser's subscription. */
export async function getNotificationSettings(input: { endpoint?: string | null; timezone?: string | null }): Promise<NotificationSettings> {
  const user = await getCurrentUser();
  if (input.timezone && isValidTimeZone(input.timezone)) await updateReminderTimezone(user.id, input.timezone);
  const [rules, cards, subscribed] = await Promise.all([
    listReminderRules(user.id),
    listCardReminders(user.id),
    input.endpoint && isAcceptablePushEndpoint(input.endpoint) ? hasPushSubscription(user.id, input.endpoint) : Promise.resolve(false),
  ]);
  return { vapidPublicKey: vapidKeysFromEnv()?.publicKey ?? null, rules, cards, subscribed };
}

export async function removeMyReminder(ruleId: string): Promise<void> {
  const user = await getCurrentUser();
  if (typeof ruleId !== 'string') return;
  await deleteReminderRule(user.id, ruleId);
}

export async function removeMyCardReminder(id: string): Promise<void> {
  const user = await getCurrentUser();
  if (typeof id !== 'string') return;
  await deleteCardReminder(user.id, id);
}

export type SubscriptionInput = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  locale?: string | null;
  timezone?: string | null;
};

const KEY_RE = /^[A-Za-z0-9_-]+={0,2}$/;

export async function saveMyPushSubscription(input: SubscriptionInput): Promise<{ ok: boolean }> {
  const user = await getCurrentUser();
  const { endpoint, keys } = input ?? ({} as SubscriptionInput);
  if (!isAcceptablePushEndpoint(endpoint)) return { ok: false };
  if (typeof keys?.p256dh !== 'string' || typeof keys?.auth !== 'string') return { ok: false };
  if (!KEY_RE.test(keys.p256dh) || !KEY_RE.test(keys.auth) || keys.p256dh.length > 200 || keys.auth.length > 100) return { ok: false };

  const userAgent = ((await headers()).get('user-agent') ?? '').slice(0, 300) || null;
  const locale = typeof input.locale === 'string' ? input.locale.slice(0, 10) : null;
  const saved = await savePushSubscription({ userId: user.id, endpoint, p256dh: keys.p256dh.replace(/=+$/, ''), auth: keys.auth.replace(/=+$/, ''), locale, userAgent });
  if (!saved) return { ok: false };
  if (input.timezone && isValidTimeZone(input.timezone)) await updateReminderTimezone(user.id, input.timezone);
  return { ok: true };
}

export async function removeMyPushSubscription(endpoint: string): Promise<void> {
  const user = await getCurrentUser();
  if (!isAcceptablePushEndpoint(endpoint)) return;
  await deletePushSubscription(user.id, endpoint);
}

export async function sendMyTestPush(): Promise<{ sent: number; failed: number }> {
  const user = await getCurrentUser();
  const { sent, failed } = await sendTestPush(user.id);
  return { sent, failed };
}
