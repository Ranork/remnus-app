import { and, eq, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { createTranslator } from 'next-intl';
import { db } from '@/db';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import {
  cardReminders,
  databases,
  pages,
  pushSubscriptions,
  reminderDeliveries,
  reminderRules,
  reminderSends,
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
  localDateString,
  MAX_OFFSET_MINUTES,
  parseEventTime,
} from '@/lib/reminders/schedule';
import { reminderText } from '@/lib/reminders/text';
import { sendWebPush, vapidKeysFromEnv, type PushTarget } from '@/lib/push/webPush';

// Reminders and notifications — cookie-free domain service. The session, the role and
// the workspace lock are checked by the callers (`actions/reminders.ts`, the desktop
// poll route); the cron calls `deliverPushReminders` with no user at all.
//
//   rule        a person's "remind me N minutes before" on one date column (reminder_rules)
//   card        a person's own reminder on one row (card_reminders): its offset, or muted;
//               it overrides every column rule of that person for that row
//   due         a row whose reminder time has come, within the lookback (schedule.ts)
//   delivery    a claimed (person, row, time, channel) in reminder_sends — what makes each
//               go out once, whichever rule produced it
//
// See AGENTS.md → **Reminders and notifications**.

export type ReminderChannel = 'push' | 'desktop';

export type DueReminder = {
  /** The column rule's id, or the card reminder's id when `source` is 'card'. */
  ruleId: string;
  source: 'column' | 'card';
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
 * The arm time (`created_at`, read by `isDue`) for an upsert: kept when the offset is the
 * same, reset to now when it changes. Picking a new time that already passed must not
 * send a second notice for an event the earlier choice announced; saving the same choice
 * again (or a zone refresh) must not silence one that is about to go out.
 */
function rearmIfChanged(column: AnySQLiteColumn, next: number | null, now: Date) {
  return sql`CASE WHEN ${column} IS ${next} THEN created_at ELSE ${Math.floor(now.getTime() / 1000)} END`;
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
      // createdAt is the arm time (isDue): a changed offset re-arms (see rearmIfChanged).
      set: { offsetMinutes: input.offsetMinutes, timezone: input.timezone, createdAt: rearmIfChanged(reminderRules.offsetMinutes, input.offsetMinutes, now), updatedAt: now },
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
  const now = new Date();
  await Promise.all([
    db
      .update(reminderRules)
      .set({ timezone, updatedAt: now })
      .where(and(eq(reminderRules.userId, userId), ne(reminderRules.timezone, timezone))),
    db
      .update(cardReminders)
      .set({ timezone, updatedAt: now })
      .where(and(eq(cardReminders.userId, userId), ne(cardReminders.timezone, timezone))),
  ]);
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

// ── Card reminders ────────────────────────────────────────────────────────────

export type CardReminderSetting = { columnId: string; offsetMinutes: number | null };

/** What a card page needs for its bell: the person's card reminder and column rules. */
export async function getCardReminderState(userId: string, databaseId: string, pageId: string): Promise<{
  card: CardReminderSetting | null;
  rules: { columnId: string; offsetMinutes: number }[];
}> {
  const [cardRows, rules] = await Promise.all([
    db
      .select({ columnId: cardReminders.columnId, offsetMinutes: cardReminders.offsetMinutes })
      .from(cardReminders)
      .where(and(eq(cardReminders.userId, userId), eq(cardReminders.pageId, pageId)))
      .limit(1),
    db
      .select({ columnId: reminderRules.columnId, offsetMinutes: reminderRules.offsetMinutes })
      .from(reminderRules)
      .where(and(eq(reminderRules.userId, userId), eq(reminderRules.databaseId, databaseId)))
      .orderBy(reminderRules.createdAt),
  ]);
  return { card: cardRows[0] ?? null, rules };
}

/** The person's card reminders in one database, by row — the calendar's card menu. */
export async function listCardRemindersFor(userId: string, databaseId: string): Promise<Record<string, CardReminderSetting>> {
  const rows = await db
    .select({ pageId: cardReminders.pageId, columnId: cardReminders.columnId, offsetMinutes: cardReminders.offsetMinutes })
    .from(cardReminders)
    .where(and(eq(cardReminders.userId, userId), eq(cardReminders.databaseId, databaseId)));
  return Object.fromEntries(rows.map((r) => [r.pageId, { columnId: r.columnId, offsetMinutes: r.offsetMinutes }]));
}

/**
 * Sets (or replaces) the person's reminder on one card: an offset, or `null` to mute the
 * card. Throws when the row is not in that database, the column is not one of its
 * date/datetime columns, or the offset is not offered for the column's type.
 */
export async function setCardReminder(input: {
  userId: string;
  databaseId: string;
  pageId: string;
  columnId: string;
  offsetMinutes: number | null;
  timezone: string;
}): Promise<{ id: string }> {
  const [row] = await db
    .select({ schema: databases.schema, pageDatabaseId: pages.databaseId })
    .from(pages)
    .innerJoin(databases, eq(databases.id, pages.databaseId))
    .where(eq(pages.id, input.pageId))
    .limit(1);
  if (!row || row.pageDatabaseId !== input.databaseId) throw new Error('Card not found');
  const col = ((row.schema ?? []) as Column[]).find((c) => c.id === input.columnId);
  if (!col || !isReminderColumn(col) || !COLUMN_ID_RE.test(col.id)) throw new Error('Not a date column');
  if (input.offsetMinutes !== null && !isAllowedOffset(col.type, input.offsetMinutes)) throw new Error('Unsupported reminder time');

  const now = new Date();
  const [saved] = await db
    .insert(cardReminders)
    .values({
      id: crypto.randomUUID(),
      userId: input.userId,
      databaseId: input.databaseId,
      pageId: input.pageId,
      columnId: input.columnId,
      offsetMinutes: input.offsetMinutes,
      timezone: input.timezone,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [cardReminders.userId, cardReminders.pageId],
      set: { databaseId: input.databaseId, columnId: input.columnId, offsetMinutes: input.offsetMinutes, timezone: input.timezone, createdAt: rearmIfChanged(cardReminders.offsetMinutes, input.offsetMinutes, now), updatedAt: now },
    })
    .returning({ id: cardReminders.id });
  return { id: saved.id };
}

/** Back to the calendar setting: the card follows the person's column rule again. */
export async function deleteCardReminderFor(userId: string, pageId: string): Promise<void> {
  await db.delete(cardReminders).where(and(eq(cardReminders.userId, userId), eq(cardReminders.pageId, pageId)));
}

export async function deleteCardReminder(userId: string, id: string): Promise<void> {
  await db.delete(cardReminders).where(and(eq(cardReminders.id, id), eq(cardReminders.userId, userId)));
}

export type CardReminderSummary = {
  id: string;
  pageId: string;
  pageTitle: string;
  databaseId: string;
  databaseName: string;
  workspaceName: string;
  columnName: string;
  columnType: string;
  /** Null = muted. */
  offsetMinutes: number | null;
};

/** The person's card reminders on rows they can still open, for the settings list. */
export async function listCardReminders(userId: string): Promise<CardReminderSummary[]> {
  const rows = await db
    .select({
      id: cardReminders.id,
      pageId: cardReminders.pageId,
      pageTitle: pages.title,
      databaseId: cardReminders.databaseId,
      columnId: cardReminders.columnId,
      offsetMinutes: cardReminders.offsetMinutes,
      databaseName: workspaceItems.title,
      schema: databases.schema,
      workspaceName: workspaces.name,
    })
    .from(cardReminders)
    .innerJoin(pages, and(eq(pages.id, cardReminders.pageId), eq(pages.databaseId, cardReminders.databaseId)))
    .innerJoin(databases, eq(databases.id, cardReminders.databaseId))
    .innerJoin(workspaceItems, eq(workspaceItems.id, databases.itemId))
    .innerJoin(workspaces, eq(workspaces.id, workspaceItems.workspaceId))
    .innerJoin(
      workspaceMembers,
      and(eq(workspaceMembers.workspaceId, workspaces.id), eq(workspaceMembers.userId, cardReminders.userId)),
    )
    .where(eq(cardReminders.userId, userId))
    .orderBy(cardReminders.createdAt);

  return rows.flatMap((r) => {
    const col = ((r.schema ?? []) as Column[]).find((c) => c.id === r.columnId);
    if (!col || !isReminderColumn(col)) return [];
    return [{
      id: r.id,
      pageId: r.pageId,
      pageTitle: r.pageTitle,
      databaseId: r.databaseId,
      databaseName: r.databaseName,
      workspaceName: r.workspaceName,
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

/** Splits a list for `IN (…)` reads, so a long list never hits SQLite's variable limit. */
function chunks<T>(list: T[], size = 400): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Every reminder whose time has come at `now` (within the lookback) and has not gone out
 * on `channel` yet. `userId` narrows it to one person (the desktop poll); without it, only
 * people with a push subscription are looked at (the cron). A rule counts only while its
 * owner is still a member of the database's workspace, and a card whose status is in the
 * "complete" group is not reminded.
 *
 * Two sources: column rules (every row of a date column) and card reminders (one row).
 * A card reminder overrides all of its owner's column rules for that row — its own
 * offset, or silence when muted.
 */
export async function findDueReminders(opts: { now: number; channel: ReminderChannel; userId?: string }): Promise<DueReminder[]> {
  const { now, channel, userId } = opts;
  const from = now - DELIVERY_LOOKBACK_MS;
  const [columnDue, cardDue] = await Promise.all([
    findDueColumnReminders(from, now, userId),
    findDueCardReminders(from, now, userId),
  ]);

  // Rows with a card reminder of the same person follow that card reminder, not the rule.
  let due = columnDue;
  if (columnDue.length > 0) {
    const overridden = new Set<string>();
    for (const ids of chunks([...new Set(columnDue.map((d) => d.pageId))])) {
      const rows = await db
        .select({ userId: cardReminders.userId, pageId: cardReminders.pageId })
        .from(cardReminders)
        .where(inArray(cardReminders.pageId, ids));
      for (const r of rows) overridden.add(`${r.userId}|${r.pageId}`);
    }
    due = columnDue.filter((d) => !overridden.has(`${d.userId}|${d.pageId}`));
  }
  due = [...due, ...cardDue];
  if (due.length === 0) return due;

  // Drop what this channel already delivered (the claim below is the real guard; this
  // only keeps the list short). One notification per person, row and fire time, even when
  // two column rules of the same person land on the same row and time.
  const sentKeys = new Set<string>();
  for (const ids of chunks([...new Set(due.map((d) => d.pageId))])) {
    const sent = await db
      .select({ userId: reminderSends.userId, pageId: reminderSends.pageId, fireAt: reminderSends.fireAt })
      .from(reminderSends)
      .where(and(eq(reminderSends.channel, channel), inArray(reminderSends.pageId, ids)));
    for (const x of sent) sentKeys.add(`${x.userId}|${x.pageId}|${x.fireAt}`);
  }
  // What the 0057 ledger recorded before reminder_sends existed (column rules only).
  const legacyRuleIds = [...new Set(due.filter((d) => d.source === 'column').map((d) => d.ruleId))];
  const legacyKeys = new Set<string>();
  for (const ids of chunks(legacyRuleIds)) {
    const sent = await db
      .select({ ruleId: reminderDeliveries.ruleId, pageId: reminderDeliveries.pageId, fireAt: reminderDeliveries.fireAt })
      .from(reminderDeliveries)
      .where(and(eq(reminderDeliveries.channel, channel), inArray(reminderDeliveries.ruleId, ids)));
    for (const x of sent) legacyKeys.add(`${x.ruleId}|${x.pageId}|${x.fireAt}`);
  }

  const seen = new Set<string>();
  return due.filter((d) => {
    const at = Math.floor(d.fireAt / 1000);
    const key = `${d.userId}|${d.pageId}|${at}`;
    if (sentKeys.has(key) || seen.has(key)) return false;
    if (d.source === 'column' && legacyKeys.has(`${d.ruleId}|${d.pageId}|${at}`)) return false;
    seen.add(key);
    return true;
  });
}

async function findDueColumnReminders(from: number, now: number, userId?: string): Promise<DueReminder[]> {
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
    .where(
      userId
        ? eq(reminderRules.userId, userId)
        : sql`EXISTS (SELECT 1 FROM push_subscriptions ps WHERE ps.user_id = ${reminderRules.userId})`,
    );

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
          source: 'column',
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
  return due;
}

/**
 * Card reminders with an offset (muted ones only silence column rules). One read: the
 * row's date must fall in a window wide enough for any offset in any zone, so the scan
 * stays bounded however many card reminders exist; the exact time is worked out after.
 * A card reminder whose time came within the lookback goes out even if it was set after
 * that time (it was asked for this one card) — the ledger keeps it to once.
 */
async function findDueCardReminders(from: number, now: number, userId?: string): Promise<DueReminder[]> {
  const day = 86_400_000;
  const lo = localDateString(from - 2 * day, 'UTC');
  const hi = localDateString(now + MAX_OFFSET_MINUTES * 60_000 + 2 * day, 'UTC');
  const rows = await db
    .select({
      id: cardReminders.id,
      createdAt: cardReminders.createdAt,
      userId: cardReminders.userId,
      databaseId: cardReminders.databaseId,
      pageId: cardReminders.pageId,
      columnId: cardReminders.columnId,
      offsetMinutes: cardReminders.offsetMinutes,
      timezone: cardReminders.timezone,
      title: pages.title,
      properties: pages.properties,
      schema: databases.schema,
      databaseName: workspaceItems.title,
    })
    .from(cardReminders)
    .innerJoin(pages, and(eq(pages.id, cardReminders.pageId), eq(pages.databaseId, cardReminders.databaseId)))
    .innerJoin(databases, eq(databases.id, cardReminders.databaseId))
    .innerJoin(workspaceItems, eq(workspaceItems.id, databases.itemId))
    .innerJoin(
      workspaceMembers,
      and(eq(workspaceMembers.workspaceId, workspaceItems.workspaceId), eq(workspaceMembers.userId, cardReminders.userId)),
    )
    .where(and(
      sql`${cardReminders.offsetMinutes} IS NOT NULL`,
      userId
        ? eq(cardReminders.userId, userId)
        : sql`EXISTS (SELECT 1 FROM push_subscriptions ps WHERE ps.user_id = ${cardReminders.userId})`,
      sql`substr(json_extract(${pages.properties}, '$."' || ${cardReminders.columnId} || '"'), 1, 10) BETWEEN ${lo} AND ${hi}`,
    ))
    .limit(2000);

  const due: DueReminder[] = [];
  for (const row of rows) {
    if (row.offsetMinutes === null) continue;
    const schema = (row.schema ?? []) as Column[];
    const col = schema.find((c) => c.id === row.columnId);
    if (!col || !isReminderColumn(col) || !COLUMN_ID_RE.test(col.id)) continue;
    const props = (row.properties ?? {}) as Record<string, unknown>;
    const event = parseEventTime(props[col.id], row.timezone);
    if (!event) continue;
    const fireAt = fireTimeOf(event, row.offsetMinutes);
    // Armed when the choice was made (createdAt is reset on every change), like column
    // rules: picking a time that already passed must not fire a second notice for an
    // event the column rule already announced.
    const armedAt = row.createdAt instanceof Date ? row.createdAt.getTime() : Number(row.createdAt) * 1000;
    if (!isDue(fireAt, now, armedAt)) continue;
    if (isComplete(schema, props)) continue;
    due.push({
      ruleId: row.id,
      source: 'card',
      userId: row.userId,
      pageId: row.pageId,
      databaseId: row.databaseId,
      databaseName: row.databaseName,
      title: row.title,
      eventAt: event.at,
      allDay: event.allDay,
      fireAt,
      timezone: row.timezone,
    });
  }
  return due;
}

/** Claims one delivery; false when it was already claimed (by an overlapping run). */
export async function claimDelivery(d: Pick<DueReminder, 'userId' | 'pageId' | 'fireAt'>, channel: ReminderChannel): Promise<boolean> {
  const rows = await db
    .insert(reminderSends)
    .values({ userId: d.userId, pageId: d.pageId, fireAt: Math.floor(d.fireAt / 1000), channel, deliveredAt: new Date() })
    .onConflictDoNothing()
    .returning({ pageId: reminderSends.pageId });
  return rows.length > 0;
}

export async function pruneReminderDeliveries(now: number): Promise<number> {
  const cutoff = new Date(now - DELIVERY_RETENTION_MS);
  const [sends, legacy] = await Promise.all([
    db.delete(reminderSends).where(lt(reminderSends.deliveredAt, cutoff)),
    db.delete(reminderDeliveries).where(lt(reminderDeliveries.deliveredAt, cutoff)),
  ]);
  return (sends.rowsAffected ?? 0) + (legacy.rowsAffected ?? 0);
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

/** Whether anything can remind this person: a column rule, or a card reminder that is not muted. */
export async function userHasReminderRules(userId: string): Promise<boolean> {
  const [[rule], [card]] = await Promise.all([
    db.select({ id: reminderRules.id }).from(reminderRules).where(eq(reminderRules.userId, userId)).limit(1),
    db
      .select({ id: cardReminders.id })
      .from(cardReminders)
      .where(and(eq(cardReminders.userId, userId), sql`${cardReminders.offsetMinutes} IS NOT NULL`))
      .limit(1),
  ]);
  return !!rule || !!card;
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
