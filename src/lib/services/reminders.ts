import { and, eq, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { createTranslator } from 'next-intl';
import { db } from '@/db';
import {
  databases,
  pages,
  pushSubscriptions,
  reminderDeliveries,
  reminderRules,
  workspaceItems,
  workspaceMembers,
  workspaces,
} from '@/db/schema';
import { getStatusGroup, type SelectOption } from '@/lib/types/properties';
import {
  candidateDateRange,
  DELIVERY_LOOKBACK_MS,
  fireTimeOf,
  isAllowedOffset,
  isDue,
  parseEventTime,
} from '@/lib/reminders/schedule';
import { reminderText } from '@/lib/reminders/text';
import { sendWebPush, vapidKeysFromEnv, type PushTarget } from '@/lib/push/webPush';

// Reminders and notifications — cookie-free domain service. The session, the role and
// the workspace lock are checked by the callers (`actions/reminders.ts`, the desktop
// poll route); the cron calls `deliverPushReminders` with no user at all.
//
//   rule        a person's "remind me N minutes before" on one date column (reminder_rules)
//   due         a row whose reminder time has come, within the lookback (schedule.ts)
//   delivery    a claimed (rule, row, time, channel) — what makes each go out once
//
// See AGENTS.md → **Reminders and notifications**.

export type ReminderChannel = 'push' | 'desktop';

export type DueReminder = {
  ruleId: string;
  userId: string;
  pageId: string;
  databaseId: string;
  databaseName: string;
  title: string;
  eventAt: number;
  allDay: boolean;
  fireAt: number;
  timezone: string;
};

type Column = { id: string; name?: string; type: string; options?: (string | SelectOption)[] };

const COLUMN_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const DELIVERY_RETENTION_MS = 30 * 86_400_000;
const LOCALES = ['en', 'tr', 'hi', 'es', 'fr', 'de', 'zh', 'ru'] as const;
type Locale = (typeof LOCALES)[number];

export function isReminderColumn(col: { type?: string } | null | undefined): boolean {
  return col?.type === 'date' || col?.type === 'datetime';
}

// ── Rules ──────────────────────────────────────────────────────────────────────

export async function getReminderRule(userId: string, databaseId: string, columnId: string) {
  const [rule] = await db
    .select({ id: reminderRules.id, offsetMinutes: reminderRules.offsetMinutes })
    .from(reminderRules)
    .where(and(eq(reminderRules.userId, userId), eq(reminderRules.databaseId, databaseId), eq(reminderRules.columnId, columnId)))
    .limit(1);
  return rule ?? null;
}

/**
 * Sets (or replaces) the person's reminder on a column. Throws on a column that is not a
 * date/datetime column of that database or an offset its type does not offer.
 */
export async function upsertReminderRule(input: {
  userId: string;
  databaseId: string;
  columnId: string;
  offsetMinutes: number;
  timezone: string;
}): Promise<{ id: string }> {
  const [dbRow] = await db.select({ schema: databases.schema }).from(databases).where(eq(databases.id, input.databaseId)).limit(1);
  const col = ((dbRow?.schema ?? []) as Column[]).find((c) => c.id === input.columnId);
  if (!col || !isReminderColumn(col) || !COLUMN_ID_RE.test(col.id)) throw new Error('Not a date column');
  if (!isAllowedOffset(col.type, input.offsetMinutes)) throw new Error('Unsupported reminder time');

  const now = new Date();
  const [row] = await db
    .insert(reminderRules)
    .values({
      id: crypto.randomUUID(),
      userId: input.userId,
      databaseId: input.databaseId,
      columnId: input.columnId,
      offsetMinutes: input.offsetMinutes,
      timezone: input.timezone,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [reminderRules.userId, reminderRules.databaseId, reminderRules.columnId],
      set: { offsetMinutes: input.offsetMinutes, timezone: input.timezone, updatedAt: now },
    })
    .returning({ id: reminderRules.id });
  return { id: row.id };
}

export async function deleteReminderRule(userId: string, ruleId: string): Promise<void> {
  await db.delete(reminderRules).where(and(eq(reminderRules.id, ruleId), eq(reminderRules.userId, userId)));
}

export async function deleteReminderRuleFor(userId: string, databaseId: string, columnId: string): Promise<void> {
  await db
    .delete(reminderRules)
    .where(and(eq(reminderRules.userId, userId), eq(reminderRules.databaseId, databaseId), eq(reminderRules.columnId, columnId)));
}

/** Keeps the zone on the person's rules in step with the device they use (a trip, a move). */
export async function updateReminderTimezone(userId: string, timezone: string): Promise<void> {
  await db
    .update(reminderRules)
    .set({ timezone, updatedAt: new Date() })
    .where(and(eq(reminderRules.userId, userId), ne(reminderRules.timezone, timezone)));
}

export type ReminderRuleSummary = {
  id: string;
  databaseId: string;
  databaseName: string;
  workspaceName: string;
  columnId: string;
  columnName: string;
  columnType: string;
  offsetMinutes: number;
};

/** The person's rules on databases they can still open, with names for the settings list. */
export async function listReminderRules(userId: string, onlyWorkspaceId?: string | null): Promise<ReminderRuleSummary[]> {
  const rows = await db
    .select({
      id: reminderRules.id,
      databaseId: reminderRules.databaseId,
      columnId: reminderRules.columnId,
      offsetMinutes: reminderRules.offsetMinutes,
      databaseName: workspaceItems.title,
      schema: databases.schema,
      workspaceId: workspaces.id,
      workspaceName: workspaces.name,
    })
    .from(reminderRules)
    .innerJoin(databases, eq(databases.id, reminderRules.databaseId))
    .innerJoin(workspaceItems, eq(workspaceItems.id, databases.itemId))
    .innerJoin(workspaces, eq(workspaces.id, workspaceItems.workspaceId))
    .innerJoin(
      workspaceMembers,
      and(eq(workspaceMembers.workspaceId, workspaces.id), eq(workspaceMembers.userId, reminderRules.userId)),
    )
    .where(eq(reminderRules.userId, userId))
    .orderBy(reminderRules.createdAt);

  return rows
    .filter((r) => !onlyWorkspaceId || r.workspaceId === onlyWorkspaceId)
    .flatMap((r) => {
      const col = ((r.schema ?? []) as Column[]).find((c) => c.id === r.columnId);
      if (!col || !isReminderColumn(col)) return [];
      return [{
        id: r.id,
        databaseId: r.databaseId,
        databaseName: r.databaseName,
        workspaceName: r.workspaceName,
        columnId: r.columnId,
        columnName: col.name ?? '',
        columnType: col.type,
        offsetMinutes: r.offsetMinutes,
      }];
    });
}

// ── Push subscriptions ────────────────────────────────────────────────────────

/**
 * Stores a browser's subscription for the person. Answers false when the endpoint is
 * registered to someone else and the caller did not present that subscription's keys.
 *
 * The endpoint belongs to the browser, so when someone else signs in on it the row moves
 * to them — but only on proof of possession: the same `p256dh` + `auth`, which only that
 * browser's push manager hands out. Knowing an endpoint URL alone is not enough to take
 * over (or silence) another person's subscription.
 */
export async function savePushSubscription(input: {
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  locale: string | null;
  userAgent: string | null;
}): Promise<boolean> {
  const now = new Date();
  const rows = await db
    .insert(pushSubscriptions)
    .values({ id: crypto.randomUUID(), ...input, createdAt: now })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId: input.userId, p256dh: input.p256dh, auth: input.auth, locale: input.locale, userAgent: input.userAgent },
      setWhere: or(
        eq(pushSubscriptions.userId, input.userId),
        and(eq(pushSubscriptions.p256dh, input.p256dh), eq(pushSubscriptions.auth, input.auth)),
      ),
    })
    .returning({ id: pushSubscriptions.id });
  return rows.length > 0;
}

export async function deletePushSubscription(userId: string, endpoint: string): Promise<void> {
  await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
}

export async function hasPushSubscription(userId: string, endpoint: string): Promise<boolean> {
  const [row] = await db
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)))
    .limit(1);
  return !!row;
}

// ── Finding what is due ───────────────────────────────────────────────────────

function isComplete(schema: Column[], properties: Record<string, unknown>): boolean {
  const status = schema.find((c) => c.type === 'status');
  if (!status) return false;
  const value = properties?.[status.id];
  if (typeof value !== 'string' || !value) return false;
  const option = (status.options ?? []).find((o) => (typeof o === 'string' ? o : o.value) === value);
  return option ? getStatusGroup(option) === 'complete' : false;
}

/**
 * Every reminder whose time has come at `now` (within the lookback) and has not gone out
 * on `channel` yet. `userId` narrows it to one person (the desktop poll); without it, only
 * people with a push subscription are looked at (the cron). A rule counts only while its
 * owner is still a member of the database's workspace, and a card whose status is in the
 * "complete" group is not reminded.
 */
export async function findDueReminders(opts: { now: number; channel: ReminderChannel; userId?: string }): Promise<DueReminder[]> {
  const { now, channel, userId } = opts;
  const conditions = [
    userId
      ? eq(reminderRules.userId, userId)
      : sql`EXISTS (SELECT 1 FROM push_subscriptions ps WHERE ps.user_id = ${reminderRules.userId})`,
  ];

  const rules = await db
    .select({
      id: reminderRules.id,
      userId: reminderRules.userId,
      databaseId: reminderRules.databaseId,
      columnId: reminderRules.columnId,
      offsetMinutes: reminderRules.offsetMinutes,
      timezone: reminderRules.timezone,
      createdAt: reminderRules.createdAt,
      schema: databases.schema,
      databaseName: workspaceItems.title,
    })
    .from(reminderRules)
    .innerJoin(databases, eq(databases.id, reminderRules.databaseId))
    .innerJoin(workspaceItems, eq(workspaceItems.id, databases.itemId))
    .innerJoin(
      workspaceMembers,
      and(eq(workspaceMembers.workspaceId, workspaceItems.workspaceId), eq(workspaceMembers.userId, reminderRules.userId)),
    )
    .where(and(...conditions));

  const from = now - DELIVERY_LOOKBACK_MS;
  const due: DueReminder[] = [];

  // A handful of rules at a time: each is one indexed range read of its database's rows.
  const CHUNK = 8;
  for (let i = 0; i < rules.length; i += CHUNK) {
    const batch = await Promise.all(rules.slice(i, i + CHUNK).map(async (rule) => {
      const schema = (rule.schema ?? []) as Column[];
      const col = schema.find((c) => c.id === rule.columnId);
      if (!col || !isReminderColumn(col) || !COLUMN_ID_RE.test(col.id)) return [];
      const createdAt = rule.createdAt instanceof Date ? rule.createdAt.getTime() : Number(rule.createdAt) * 1000;
      const { lo, hi } = candidateDateRange(from, now, rule.offsetMinutes, rule.timezone);
      const path = `$."${col.id}"`;
      const rows = await db
        .select({ id: pages.id, title: pages.title, properties: pages.properties })
        .from(pages)
        .where(and(
          eq(pages.databaseId, rule.databaseId),
          sql`substr(json_extract(${pages.properties}, ${path}), 1, 10) BETWEEN ${lo} AND ${hi}`,
        ))
        .limit(500);

      const found: DueReminder[] = [];
      for (const row of rows) {
        const props = (row.properties ?? {}) as Record<string, unknown>;
        const event = parseEventTime(props[col.id], rule.timezone);
        if (!event) continue;
        const fireAt = fireTimeOf(event, rule.offsetMinutes);
        if (!isDue(fireAt, now, createdAt)) continue;
        if (isComplete(schema, props)) continue;
        found.push({
          ruleId: rule.id,
          userId: rule.userId,
          pageId: row.id,
          databaseId: rule.databaseId,
          databaseName: rule.databaseName,
          title: row.title,
          eventAt: event.at,
          allDay: event.allDay,
          fireAt,
          timezone: rule.timezone,
        });
      }
      return found;
    }));
    due.push(...batch.flat());
  }

  if (due.length === 0) return due;

  // Drop what this channel already delivered (the claim below is the real guard; this
  // only keeps the list short).
  const sent = await db
    .select({ ruleId: reminderDeliveries.ruleId, pageId: reminderDeliveries.pageId, fireAt: reminderDeliveries.fireAt })
    .from(reminderDeliveries)
    .where(and(
      eq(reminderDeliveries.channel, channel),
      inArray(reminderDeliveries.ruleId, [...new Set(due.map((d) => d.ruleId))]),
    ));
  const sentKeys = new Set(sent.map((s) => `${s.ruleId}|${s.pageId}|${s.fireAt}`));
  return due.filter((d) => !sentKeys.has(`${d.ruleId}|${d.pageId}|${Math.floor(d.fireAt / 1000)}`));
}

/** Claims one delivery; false when it was already claimed (by an overlapping run). */
export async function claimDelivery(d: Pick<DueReminder, 'ruleId' | 'pageId' | 'fireAt'>, channel: ReminderChannel): Promise<boolean> {
  const rows = await db
    .insert(reminderDeliveries)
    .values({ ruleId: d.ruleId, pageId: d.pageId, fireAt: Math.floor(d.fireAt / 1000), channel, deliveredAt: new Date() })
    .onConflictDoNothing()
    .returning({ ruleId: reminderDeliveries.ruleId });
  return rows.length > 0;
}

export async function pruneReminderDeliveries(now: number): Promise<number> {
  const res = await db.delete(reminderDeliveries).where(lt(reminderDeliveries.deliveredAt, new Date(now - DELIVERY_RETENTION_MS)));
  return res.rowsAffected ?? 0;
}

// ── Delivery ──────────────────────────────────────────────────────────────────

const translators = new Map<Locale, ReturnType<typeof createTranslator>>();
async function reminderTranslator(locale: string | null): Promise<{ locale: Locale; t: (key: string, values?: Record<string, string | number>) => string }> {
  const lang = (LOCALES as readonly string[]).includes(locale ?? '') ? (locale as Locale) : 'en';
  let t = translators.get(lang);
  if (!t) {
    const messages = (await import(`../../../messages/${lang}.json`)).default;
    t = createTranslator({ locale: lang, messages, namespace: 'Reminders' });
    translators.set(lang, t);
  }
  const translate = t as unknown as (key: string, values?: Record<string, string | number>) => string;
  return { locale: lang, t: translate };
}

export type PushPayload = { title: string; body: string; url: string; tag: string };

export function reminderUrl(d: Pick<DueReminder, 'databaseId' | 'pageId'>): string {
  return `/db/${d.databaseId}/${d.pageId}`;
}

type Subscription = PushTarget & { id: string; locale: string | null };

async function pushToSubscriptions(subs: Subscription[], build: (locale: string | null) => Promise<PushPayload>, topic?: string) {
  const keys = vapidKeysFromEnv();
  if (!keys) return { sent: 0, failed: subs.length, removed: 0 };
  let sent = 0;
  let failed = 0;
  let removed = 0;
  await Promise.all(subs.map(async (sub) => {
    const payload = await build(sub.locale);
    const result = await sendWebPush(sub, payload, keys, { topic });
    if (result.ok) {
      sent += 1;
      await db.update(pushSubscriptions).set({ lastSuccessAt: new Date() }).where(eq(pushSubscriptions.id, sub.id)).catch(() => {});
    } else {
      failed += 1;
      if (result.gone) {
        removed += 1;
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id)).catch(() => {});
      } else {
        console.warn(`[reminders] push failed (${result.status}): ${result.error}`);
      }
    }
  }));
  return { sent, failed, removed };
}

async function subscriptionsOf(userIds: string[]): Promise<Map<string, Subscription[]>> {
  const map = new Map<string, Subscription[]>();
  if (userIds.length === 0) return map;
  const rows = await db
    .select({
      id: pushSubscriptions.id,
      userId: pushSubscriptions.userId,
      endpoint: pushSubscriptions.endpoint,
      p256dh: pushSubscriptions.p256dh,
      auth: pushSubscriptions.auth,
      locale: pushSubscriptions.locale,
    })
    .from(pushSubscriptions)
    .where(inArray(pushSubscriptions.userId, userIds));
  for (const r of rows) {
    const list = map.get(r.userId) ?? [];
    list.push(r);
    map.set(r.userId, list);
  }
  return map;
}

/** The cron's job: push every due reminder to its owner's subscribed browsers, once. */
export async function deliverPushReminders(now = Date.now()) {
  if (!vapidKeysFromEnv()) return { configured: false, due: 0, sent: 0, failed: 0, removed: 0 };
  const due = await findDueReminders({ now, channel: 'push' });
  const claimed: DueReminder[] = [];
  for (const d of due) if (await claimDelivery(d, 'push')) claimed.push(d);

  const subs = await subscriptionsOf([...new Set(claimed.map((d) => d.userId))]);
  let sent = 0;
  let failed = 0;
  let removed = 0;
  for (const d of claimed) {
    const r = await pushToSubscriptions(subs.get(d.userId) ?? [], async (locale) => {
      const { locale: lang, t } = await reminderTranslator(locale);
      const text = reminderText(t, lang, { ...d, now });
      return { ...text, url: reminderUrl(d), tag: `reminder-${d.pageId}` };
    }, `r${d.pageId.replace(/-/g, '').slice(0, 30)}`);
    sent += r.sent;
    failed += r.failed;
    removed += r.removed;
  }
  return { configured: true, due: due.length, sent, failed, removed };
}

/** The desktop poll: due reminders of one person, claimed for the desktop channel. */
export async function takeDesktopReminders(userId: string, now = Date.now()): Promise<DueReminder[]> {
  const due = await findDueReminders({ now, channel: 'desktop', userId });
  const claimed: DueReminder[] = [];
  for (const d of due) if (await claimDelivery(d, 'desktop')) claimed.push(d);
  return claimed;
}

export async function userHasReminderRules(userId: string): Promise<boolean> {
  const [row] = await db.select({ id: reminderRules.id }).from(reminderRules).where(eq(reminderRules.userId, userId)).limit(1);
  return !!row;
}

/** A test notification to every browser the person subscribed (settings → "Send a test"). */
export async function sendTestPush(userId: string) {
  const subs = (await subscriptionsOf([userId])).get(userId) ?? [];
  if (subs.length === 0) return { sent: 0, failed: 0, removed: 0 };
  return pushToSubscriptions(subs, async (locale) => {
    const { t } = await reminderTranslator(locale);
    return { title: t('testTitle'), body: t('testBody'), url: '/app', tag: 'reminder-test' };
  });
}
