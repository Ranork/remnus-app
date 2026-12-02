'use server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { databases, workspaceItems, workspaceMembers } from '@/db/schema';
import { getSessionAllowingWorkspaceLock } from '@/lib/auth/session';
import { lockClaimsOf } from '@/lib/auth/workspaceLock';
import { roleAllows } from '@/lib/auth/workspaceRole';
import { addQuickCapture } from '@/lib/services/quickAdd';
import { QUICK_ADD_MAX_CHARS } from '@/lib/quickAddText';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type QuickAddRowResult =
  | { ok: true; rowId: string; databaseId: string; title: string }
  | { ok: false; reason: 'signed-out' | 'view-only' | 'not-found' | 'empty' | 'invalid' | 'conflict' };

/**
 * Saves a quick-add capture as a row of `databaseId` (Mobile PWA phase 2). Answers with a
 * result instead of throwing for everything the page should react to — production hides a
 * thrown action's message, and the page must tell "sign in again" and "you can only view
 * this" apart from "no connection" (which keeps the note on the device and retries).
 *
 * `rowId` is made on the device and kept until a save succeeds, so a retry after a lost
 * answer never makes a second row.
 */
export async function quickAddRow(input: { rowId: string; databaseId: string; text: string }): Promise<QuickAddRowResult> {
  const { rowId, databaseId, text } = input ?? ({} as typeof input);
  if (typeof rowId !== 'string' || !UUID_RE.test(rowId) || typeof databaseId !== 'string' || typeof text !== 'string') {
    return { ok: false, reason: 'invalid' };
  }
  if (text.length > QUICK_ADD_MAX_CHARS * 2) return { ok: false, reason: 'invalid' };

  // The session without the redirect `getCurrentUser` would do: the page sends the person
  // to sign in and back itself, with the note still on the device.
  const session = await getSessionAllowingWorkspaceLock();
  const user = session?.user;
  if (!user?.id) return { ok: false, reason: 'signed-out' };

  const [target] = await db
    .select({ workspaceId: workspaceItems.workspaceId })
    .from(databases)
    .innerJoin(workspaceItems, eq(databases.itemId, workspaceItems.id))
    .where(eq(databases.id, databaseId))
    .limit(1);
  if (!target) return { ok: false, reason: 'not-found' };

  // A project window (`npx remnus open`) only reaches its own workspace — checked before
  // the admin shortcut, as everywhere else.
  const lockedTo = lockClaimsOf(user).workspaceLock;
  if (lockedTo && lockedTo !== target.workspaceId) return { ok: false, reason: 'not-found' };

  if (user.role !== 'admin') {
    const [member] = await db
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, target.workspaceId), eq(workspaceMembers.userId, user.id)))
      .limit(1);
    if (!member) return { ok: false, reason: 'not-found' };
    if (!roleAllows(member.role, 'edit')) return { ok: false, reason: 'view-only' };
  }

  return addQuickCapture(target.workspaceId, databaseId, rowId, text);
}
