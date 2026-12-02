import { and, asc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { databases, pages, workspaceItems, workspaceMembers, workspaces } from '@/db/schema';
import { roleAllows } from '@/lib/auth/workspaceRole';
import { createPageInWorkspace } from '@/lib/services/workspace';
import { splitCapture } from '@/lib/quickAddText';

// Quick add (Mobile PWA phase 2): the databases a person can drop a captured idea into, and
// the capture itself. Cookie-free; the session and the workspace lock are checked by the
// caller (the /quick-add page and `quickAddRow`).

export type QuickAddTarget = {
  databaseId: string;
  title: string;
  icon: string | null;
  iconColor: string | null;
  workspaceId: string;
  workspaceName: string;
};

/**
 * Every database in the workspaces where `userId` may add rows — a viewer's workspaces
 * are left out, as are workspaces the person hid from their sidebar. `onlyWorkspaceId`
 * confines it to one workspace (a project window).
 */
export async function listQuickAddTargets(userId: string, onlyWorkspaceId?: string | null): Promise<QuickAddTarget[]> {
  const rows = await db
    .select({
      databaseId: databases.id,
      title: workspaceItems.title,
      icon: workspaceItems.icon,
      iconColor: workspaceItems.iconColor,
      workspaceId: workspaces.id,
      workspaceName: workspaces.name,
      role: workspaceMembers.role,
      hidden: workspaceMembers.hidden,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .innerJoin(workspaceItems, and(eq(workspaceItems.workspaceId, workspaces.id), eq(workspaceItems.type, 'database')))
    .innerJoin(databases, eq(databases.itemId, workspaceItems.id))
    .where(
      onlyWorkspaceId
        ? and(eq(workspaceMembers.userId, userId), eq(workspaceMembers.workspaceId, onlyWorkspaceId))
        : eq(workspaceMembers.userId, userId),
    )
    .orderBy(asc(workspaces.sortOrder), asc(workspaces.name), asc(workspaceItems.title));

  return rows
    .filter((r) => roleAllows(r.role, 'edit') && !r.hidden)
    .map(({ role: _role, hidden: _hidden, ...target }) => target);
}

export type QuickAddResult =
  | { ok: true; rowId: string; databaseId: string; title: string }
  | { ok: false; reason: 'empty' | 'not-found' | 'conflict' };

/**
 * Adds the captured text to a database as a row: the first line is the title, the rest
 * the body; the row starts with the database's column defaults (`rowDefaults`, inside
 * `createPageInWorkspace`). `rowId` comes from the device and makes a retry after a lost
 * answer safe: the same id never makes a second row.
 */
export async function addQuickCapture(
  workspaceId: string,
  databaseId: string,
  rowId: string,
  text: string,
): Promise<QuickAddResult> {
  const { title, body } = splitCapture(text);
  if (!title) return { ok: false, reason: 'empty' };

  const [existing] = await db
    .select({ databaseId: pages.databaseId, title: pages.title })
    .from(pages)
    .where(eq(pages.id, rowId))
    .limit(1);
  if (existing) {
    return existing.databaseId === databaseId
      ? { ok: true, rowId, databaseId, title: existing.title }
      : { ok: false, reason: 'conflict' };
  }

  await createPageInWorkspace(workspaceId, { id: rowId, databaseId, title, content: body });
  return { ok: true, rowId, databaseId, title };
}
