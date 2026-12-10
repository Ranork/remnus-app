'use server';

import { db } from '@/db';
import { pages, databases, workspaceItems, workspaceMembers } from '@/db/schema';
import { and, eq, inArray } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { getCurrentUserAllowingWorkspaceLock } from '@/lib/auth/session';
import { assertWorkspaceLockAllows } from '@/lib/auth/workspaceLock';
import { deleteWorkspaceItem } from './workspace';
import { recordDeletionTombstone } from '@/lib/services/workspace';
import { purgeReferencesTo, removePageLinksFor } from '@/lib/services/pageLinks';
import {
  clearAllOccurrences,
  createSeriesFromPage,
  deleteOccurrences,
  detachOccurrence,
  endSeriesAt,
  getScopeImpact,
  getSeriesForDatabase,
  horizonFor,
  pruneEmptySeries,
  replaceSeriesRule,
  splitSeriesAt,
  topUpDatabaseSeries,
  type RecurrenceScope,
  type ScopeImpact,
} from '@/lib/services/recurrence';
import { normalizeRule, type RecurrenceRule } from '@/lib/recurrence/rule';
import { roleAllows, roleRefusal, type WorkspaceNeed } from '@/lib/auth/workspaceRole';
import { getReminderRule, listCardRemindersFor, type CardReminderSetting } from '@/lib/services/reminders';

// Session-aware wrappers over `services/recurrence.ts`. Everything here goes
// through `assertDatabaseAccess` and finishes with the same realtime publish +
// revalidate the other database mutations use, so a series change lands on
// other open clients exactly like a normal row edit does.

async function assertDatabaseAccess(databaseId: string, need: WorkspaceNeed = 'read'): Promise<{ userId: string; workspaceId: string }> {
  const user = await getCurrentUserAllowingWorkspaceLock();

  const [row] = await db
    .select({ workspaceId: workspaceItems.workspaceId })
    .from(databases)
    .innerJoin(workspaceItems, eq(databases.itemId, workspaceItems.id))
    .where(eq(databases.id, databaseId))
    .limit(1);

  if (!row) throw new Error('Database not found');

  // Project windows are confined to their workspace — checked before any admin shortcut.
  await assertWorkspaceLockAllows(user, row.workspaceId);

  if (user.role !== 'admin') {
    const [member] = await db
      .select({ id: workspaceMembers.id, role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, row.workspaceId),
          eq(workspaceMembers.userId, user.id),
        ),
      )
      .limit(1);

    if (!member) throw new Error('Unauthorized: no access to this database');

    // A viewer reads; changing anything needs a member.

    if (!roleAllows(member.role, need)) throw await roleRefusal(need);
  }

  return { userId: user.id, workspaceId: row.workspaceId };
}

async function assertPageAccess(pageId: string, need: WorkspaceNeed = 'read') {
  const [page] = await db
    .select({ databaseId: pages.databaseId, seriesId: pages.seriesId, occurrenceDate: pages.occurrenceDate })
    .from(pages)
    .where(eq(pages.id, pageId))
    .limit(1);
  if (!page) throw new Error('Page not found');
  const access = await assertDatabaseAccess(page.databaseId, need);
  return { ...access, ...page };
}

function finish(databaseId: string) {
  revalidatePath(`/db/${databaseId}`);
}

/**
 * Runs the side effects a deleted row normally gets from `deletePage`. Series
 * deletes bypass that action (they remove many rows at once), so the cleanup has
 * to be replayed here — skipping it would leave dead sub-pages, dangling link
 * rows, and embedded child-block buttons pointing at cards that no longer exist.
 */
async function cleanUpDeletedPages(pageIds: string[], workspaceId: string) {
  if (pageIds.length === 0) return;

  const titles = await db
    .select({ id: pages.id, title: pages.title })
    .from(pages)
    .where(inArray(pages.id, pageIds));
  const titleById = new Map(titles.map((t) => [t.id, t.title]));

  const subItems = await db
    .select({ id: workspaceItems.id })
    .from(workspaceItems)
    .where(inArray(workspaceItems.parentId, pageIds));
  for (const item of subItems) {
    await deleteWorkspaceItem(item.id);
  }

  for (let i = 0; i < pageIds.length; i += 50) {
    await db.delete(pages).where(inArray(pages.id, pageIds.slice(i, i + 50)));
  }

  for (const id of pageIds) {
    await recordDeletionTombstone(workspaceId, id, 'database_row', titleById.get(id) ?? '');
  }

  // Order matters: the purge finds referencing pages THROUGH the link rows, so
  // it has to run before those rows are dropped.
  await purgeReferencesTo(pageIds);
  await removePageLinksFor(pageIds);
}

// ── reads ─────────────────────────────────────────────────────────────────────

export interface SeriesSummary {
  id: string;
  dateColId: string;
  rule: RecurrenceRule;
  parentSeriesId: string | null;
}

/**
 * The series map the calendar needs to badge its cards, plus a materialization
 * top-up for the window the user is looking at.
 *
 * Topping up on read is what makes an open-ended series work without any cron:
 * navigating the calendar forward past the horizon simply extends it. `windowEnd`
 * is the last day currently visible.
 */
export async function loadRecurrenceState(
  databaseId: string,
  windowEnd?: string,
  /** The calendar's date column: also answers the caller's own reminder on it, so the
   *  calendar's bell knows its state without a second action on mount (V2 R9). */
  reminderColumnId?: string,
): Promise<{
  series: SeriesSummary[];
  created: number;
  reminder?: { offsetMinutes: number } | null;
  /** The caller's card reminders in this database, by row (with `reminderColumnId`). */
  cardReminders?: Record<string, CardReminderSetting>;
}> {
  const { userId } = await assertDatabaseAccess(databaseId);

  const { created } = await topUpDatabaseSeries(databaseId, horizonFor(windowEnd));
  const [series, reminder, cardReminders] = await Promise.all([
    getSeriesForDatabase(databaseId),
    reminderColumnId ? getReminderRule(userId, databaseId, reminderColumnId).catch(() => undefined) : Promise.resolve(undefined),
    // Best-effort: a failure here must not cost the calendar its series state.
    reminderColumnId ? listCardRemindersFor(userId, databaseId).catch(() => undefined) : Promise.resolve(undefined),
  ]);

  if (created > 0) finish(databaseId);

  return {
    created,
    ...(reminder !== undefined ? { reminder: reminder ? { offsetMinutes: reminder.offsetMinutes } : null } : {}),
    ...(cardReminders !== undefined ? { cardReminders } : {}),
    series: series.map((s) => ({
      id: s.id,
      dateColId: s.dateColId,
      rule: s.rule,
      parentSeriesId: s.parentSeriesId,
    })),
  };
}

/** Powers the "this will affect N cards, M of them have content" line in the
 *  scope dialog — read-only, safe to call while the user is still deciding. */
export async function previewScopeImpact(
  pageId: string,
  scope: RecurrenceScope,
): Promise<ScopeImpact | null> {
  await assertPageAccess(pageId);
  return getScopeImpact(pageId, scope);
}

// ── writes ────────────────────────────────────────────────────────────────────

/** Turns an ordinary card into the first occurrence of a new series. */
export async function setPageRecurrence(
  pageId: string,
  dateColId: string,
  rule: RecurrenceRule,
): Promise<{ seriesId: string; created: number } | null> {
  const { userId, databaseId } = await assertPageAccess(pageId, 'edit');

  if (!normalizeRule(rule)) throw new Error('Invalid recurrence rule');

  const result = await createSeriesFromPage(pageId, dateColId, rule, userId);
  finish(databaseId);
  return result;
}

/**
 * Changes the rhythm of a series.
 *
 * `thisAndFollowing` (the default the UI offers) SPLITS: the current series is
 * closed the day before this occurrence and a new one starts here — which is
 * what makes "I ran this daily for a week, now make it weekly" leave last
 * week's cards exactly as they were.
 *
 * `all` re-rhythms the series from its own start date instead, rewriting the
 * past as well. Both scopes preserve occurrences that already carry content.
 */
export async function changeSeriesRule(
  pageId: string,
  newRule: RecurrenceRule,
  scope: 'thisAndFollowing' | 'all',
) {
  const { userId, databaseId, seriesId, occurrenceDate } = await assertPageAccess(pageId, 'edit');
  if (!seriesId) throw new Error('This card is not part of a series');
  if (!normalizeRule(newRule)) throw new Error('Invalid recurrence rule');

  const result =
    scope === 'all'
      ? await replaceSeriesRule(seriesId, newRule)
      : await splitSeriesAt(seriesId, occurrenceDate ?? newRule.startDate, newRule, userId);

  finish(databaseId);
  return result;
}

/** The three-way delete: this card / this and the following / all of them. */
export async function deleteRecurringPage(
  pageId: string,
  scope: RecurrenceScope,
  includeDirty = false,
): Promise<{ deleted: number; preserved: number }> {
  const { workspaceId, databaseId } = await assertPageAccess(pageId, 'edit');

  const result = await deleteOccurrences(pageId, scope, includeDirty);
  if (!result) {
    // Not a series card after all — fall back to the plain single-row delete.
    await cleanUpDeletedPages([pageId], workspaceId);
    finish(databaseId);
    return { deleted: 1, preserved: 0 };
  }

  await cleanUpDeletedPages(result.deletedIds, workspaceId);
  await pruneEmptySeries(databaseId);
  finish(databaseId);

  return { deleted: result.deletedIds.length, preserved: result.preserved };
}

/** "Seriden çıkar" — the card stays, stops following the rule. */
export async function detachPageFromSeries(pageId: string): Promise<boolean> {
  const { databaseId } = await assertPageAccess(pageId, 'edit');
  const ok = await detachOccurrence(pageId);
  if (ok) finish(databaseId);
  return ok;
}

/**
 * "Kaldır tekrarı" — the scoped counterpart to `deleteRecurringPage`: nothing
 * is ever deleted here, occurrences just stop belonging to a series and
 * become ordinary standalone cards, so there is no dirty-content checkbox to
 * offer. `thisAndFollowing` ends the rhythm from this card on (past cards
 * keep their series membership and history, frozen); `all` clears the link on
 * every occurrence, past and future, and drops the series record.
 */
export async function endSeriesRecurrence(
  pageId: string,
  scope: 'thisAndFollowing' | 'all',
): Promise<{ removed: number } | null> {
  const { databaseId, seriesId, occurrenceDate } = await assertPageAccess(pageId, 'edit');
  if (!seriesId) return null;

  const result =
    scope === 'all' || !occurrenceDate
      ? await clearAllOccurrences(seriesId, databaseId)
      : await endSeriesAt(seriesId, occurrenceDate);
  if (!result) return null;

  finish(databaseId);
  return result;
}
