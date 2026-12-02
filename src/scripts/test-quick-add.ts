/**
 * Quick add (Mobile PWA phase 2), the parts that decide what is saved:
 *
 *  - the text rules (no database): the first line is the title, the rest the body, a
 *    pasted paragraph is cut into a title without losing a word; what an Android share
 *    (title, text, url) puts in the box for the apps people share from;
 *  - the targets: every database of the workspaces the person may edit — not a viewer's
 *    workspace, not one they hid, only the project's own in a project window;
 *  - the capture: a row with the database's column defaults, and a retry with the same
 *    row id (an answer lost on a bad connection) never makes a second row.
 *
 * **Local only.** It writes two workspaces and deletes them again; it refuses a non-`file:` URL.
 *
 *   DATABASE_URL="file:local.db" npm run test:quick-add
 */
import 'dotenv/config';

import { and, eq, sql } from 'drizzle-orm';
import Module from 'module';
import { db } from '@/db';
import { pages, users, workspaceMembers, workspaces } from '@/db/schema';
import { composeShared, splitCapture } from '@/lib/quickAddText';

const url = process.env.DATABASE_URL ?? 'file:local.db';
if (!url.startsWith('file:')) {
  console.error(`Refusing to run against a remote database (${url.split('@').pop()}). Set DATABASE_URL="file:local.db".`);
  process.exit(1);
}

// `server-only` only resolves inside Next; outside it, point it at Next's own empty stub.
const moduleWithResolver = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
const resolveFilename = moduleWithResolver._resolveFilename;
moduleWithResolver._resolveFilename = (request, ...rest) =>
  resolveFilename(request === 'server-only' ? 'next/dist/compiled/server-only/empty.js' : request, ...rest);

let passed = 0;
const failures: string[] = [];
function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    passed += 1;
    console.log(`  ok   ${label}`);
  } else {
    failures.push(label);
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
const show = (v: unknown) => JSON.stringify(v);

function textRules() {
  console.log('the first line is the title:');
  let s = splitCapture('Buy a new lamp\nthe warm one\n\nfrom the shop on the corner');
  check('title and body', s.title === 'Buy a new lamp' && s.body === 'the warm one\n\nfrom the shop on the corner', show(s));
  s = splitCapture('\n\n  Idea at the top  \r\n\r\nmore');
  check('leading blank lines and CRLF are skipped, the title trimmed', s.title === 'Idea at the top' && s.body === 'more', show(s));
  check('only spaces is empty', splitCapture('  \n \n').title === '');
  const long = `${'word '.repeat(80).trim()}`;
  s = splitCapture(`${long}\nsecond line`);
  check('a pasted paragraph is cut at a word into the title', s.title.length <= 201 && s.title.endsWith('…') && !s.title.includes('wor…'), s.title);
  check('…and the whole paragraph stays in the body', s.body.startsWith(long) && s.body.endsWith('second line'), s.body.slice(0, 40));

  console.log('\nwhat a share puts in the box:');
  check(
    'title + link (YouTube): words first, link below',
    composeShared({ title: 'How to wire a lamp', text: 'https://youtu.be/abc123', url: null }) === 'How to wire a lamp\nhttps://youtu.be/abc123',
  );
  check(
    'a link alone (Instagram): the first line is left for the idea',
    composeShared({ title: null, text: 'https://www.instagram.com/reel/xyz/', url: null }) === '\nhttps://www.instagram.com/reel/xyz/',
  );
  check(
    'a caption with the link inside it (TikTok): the link moves to its own line',
    composeShared({ text: 'Cable management in 5 minutes https://vm.tiktok.com/ZM123/ #desk' }) ===
      'Cable management in 5 minutes #desk\nhttps://vm.tiktok.com/ZM123/',
    show(composeShared({ text: 'Cable management in 5 minutes https://vm.tiktok.com/ZM123/ #desk' })),
  );
  check(
    'the url field wins and is not repeated from the text',
    composeShared({ title: 'Article', text: 'Read this https://a.example/x', url: 'https://a.example/x' }) === 'Article\nRead this\nhttps://a.example/x',
    show(composeShared({ title: 'Article', text: 'Read this https://a.example/x', url: 'https://a.example/x' })),
  );
  check(
    'a sentence’s full stop is not part of the link',
    composeShared({ text: 'See https://a.example/page.' }) === 'See.\nhttps://a.example/page',
    show(composeShared({ text: 'See https://a.example/page.' })),
  );
  check(
    'a link in brackets leaves no empty brackets',
    composeShared({ text: 'Lamp idea (https://a.example/lamp)' }) === 'Lamp idea\nhttps://a.example/lamp',
    show(composeShared({ text: 'Lamp idea (https://a.example/lamp)' })),
  );
  check('the same words as title and text are kept once', composeShared({ title: 'Same', text: 'Same' }) === 'Same');
  check('a url field that is not a web link is ignored', composeShared({ text: 'Note', url: 'javascript:alert(1)' }) === 'Note');
  const saved = splitCapture(composeShared({ title: null, text: 'https://www.instagram.com/reel/xyz/' }));
  check('a link saved as it came becomes the title', saved.title === 'https://www.instagram.com/reel/xyz/' && saved.body === '', show(saved));
}

const SUFFIX = `test-quickadd-${Date.now()}`;
const userId = `${SUFFIX}-user`;
const otherId = `${SUFFIX}-other`;
const EDIT = `${SUFFIX}-edit`;
const VIEW = `${SUFFIX}-view`;
const HIDDEN = `${SUFFIX}-hidden`;

async function againstDatabase() {
  await db.run(sql`PRAGMA foreign_keys = ON`);
  const { createDatabaseInWorkspace } = await import('@/lib/services/workspace');
  const { addQuickCapture, listQuickAddTargets } = await import('@/lib/services/quickAdd');
  const { deleteWorkspaceData } = await import('@/lib/services/workspaceDeletion');

  const now = new Date();
  await db.insert(users).values([
    { id: userId, name: 'Quick Tester', email: `${userId}@example.invalid`, role: 'user' },
    { id: otherId, name: 'Owner Elsewhere', email: `${otherId}@example.invalid`, role: 'user' },
  ]);
  await db.insert(workspaces).values([
    { id: EDIT, name: 'Edit here', billingOwnerId: userId, createdAt: now, updatedAt: now },
    { id: VIEW, name: 'View only', billingOwnerId: otherId, createdAt: now, updatedAt: now },
    { id: HIDDEN, name: 'Hidden', billingOwnerId: otherId, createdAt: now, updatedAt: now },
  ]);
  await db.insert(workspaceMembers).values([
    { workspaceId: EDIT, userId, role: 'owner', createdAt: now },
    { workspaceId: VIEW, userId: otherId, role: 'owner', createdAt: now },
    { workspaceId: VIEW, userId, role: 'viewer', createdAt: now },
    { workspaceId: HIDDEN, userId: otherId, role: 'owner', createdAt: now },
    { workspaceId: HIDDEN, userId, role: 'member', hidden: true, createdAt: now },
  ]);

  try {
    const ideas = await createDatabaseInWorkspace(EDIT, {
      name: 'Content ideas',
      schema: [
        { name: 'Stage', type: 'status', options: [{ value: 'Idea', group: 'todo' }, { value: 'Done', group: 'complete' }], defaultValue: 'Idea' },
        { name: 'Channel', type: 'select', options: ['Instagram', 'YouTube'], defaultValue: 'YouTube' },
      ],
    });
    const reading = await createDatabaseInWorkspace(EDIT, { name: 'Reading list' });
    const viewDb = await createDatabaseInWorkspace(VIEW, { name: 'Their tasks' });
    const hiddenDb = await createDatabaseInWorkspace(HIDDEN, { name: 'Hidden tasks' });

    console.log('\nthe databases quick add offers:');
    const targets = await listQuickAddTargets(userId);
    const ids = targets.map((t) => t.databaseId);
    check('both databases of an editable workspace', ids.includes(ideas.databaseId) && ids.includes(reading.databaseId), show(ids));
    check('not a viewer’s workspace', !ids.includes(viewDb.databaseId));
    check('not a workspace hidden from the sidebar', !ids.includes(hiddenDb.databaseId));
    check('each names its workspace', targets.every((t) => t.workspaceName === 'Edit here' && t.workspaceId === EDIT), show(targets));
    const locked = await listQuickAddTargets(userId, VIEW);
    check('a project window of another workspace offers none of these', locked.length === 0, show(locked));

    console.log('\nsaving a capture:');
    const rowId = crypto.randomUUID();
    const first = await addQuickCapture(EDIT, ideas.databaseId, rowId, 'Reel: desk lamp\nwarm light\nhttps://youtu.be/abc');
    check('is saved', first.ok && first.rowId === rowId && first.title === 'Reel: desk lamp', show(first));
    const [row] = await db.select().from(pages).where(eq(pages.id, rowId));
    check('the first line is the title, the rest the body', row?.title === 'Reel: desk lamp' && row?.content === 'warm light\nhttps://youtu.be/abc', show({ title: row?.title, content: row?.content }));
    const props = (row?.properties ?? {}) as Record<string, unknown>;
    check('the row starts with the column defaults', Object.values(props).includes('Idea') && Object.values(props).includes('YouTube'), show(props));

    const again = await addQuickCapture(EDIT, ideas.databaseId, rowId, 'Reel: desk lamp\nwarm light\nhttps://youtu.be/abc');
    const count = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.databaseId, ideas.databaseId), eq(pages.title, 'Reel: desk lamp')));
    check('a retry with the same id answers ok', again.ok && again.rowId === rowId, show(again));
    check('…and does not make a second row', count.length === 1, `${count.length} rows`);
    const elsewhere = await addQuickCapture(EDIT, reading.databaseId, rowId, 'Something else');
    check('the same id in another database is refused', !elsewhere.ok && elsewhere.reason === 'conflict', show(elsewhere));
    const empty = await addQuickCapture(EDIT, ideas.databaseId, crypto.randomUUID(), ' \n ');
    check('an empty capture is refused', !empty.ok && empty.reason === 'empty', show(empty));
  } finally {
    for (const w of [EDIT, VIEW, HIDDEN]) await deleteWorkspaceData(w);
    await db.delete(users).where(eq(users.id, userId));
    await db.delete(users).where(eq(users.id, otherId));
  }
}

async function main() {
  textRules();
  await againstDatabase();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
