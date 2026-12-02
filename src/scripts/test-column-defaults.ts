/**
 * Column defaults through MCP, end to end through the real route handler with a real PAT:
 *
 *  - a row an agent creates (`create_page`, `bulk_create_pages`) starts with the same
 *    defaults as a row a person adds: each select/status column's `defaultValue`, and the
 *    stock Status column's first "to do" option when it has none. A value the agent gives
 *    always wins;
 *  - an agent can give a select/status column a default when it creates it
 *    (`create_database`, `update_database_schema.addColumns`), set or clear it later
 *    (`update_database_schema.defaults`), and a default that is not one of the column's
 *    options (or on a column that takes none) is refused before anything is written;
 *  - `get_database_schema` shows each column's default;
 *  - calls without the new fields behave as before.
 *
 * **Local only.** It writes a workspace and deletes it again; it refuses a non-`file:` URL.
 *
 *   DATABASE_URL="file:local.db" npm run test:column-defaults
 */
import 'dotenv/config';

import bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { eq, sql } from 'drizzle-orm';
import Module from 'module';
import { db } from '@/db';
import { agentTokens, databases, pages, users, workspaceMembers, workspaces } from '@/db/schema';
import { deleteWorkspaceData } from '@/lib/services/workspaceDeletion';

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

const SUFFIX = `test-coldef-${Date.now()}`;
const userId = `${SUFFIX}-user`;
const W = `${SUFFIX}-w`;

type Column = { id: string; name: string; type: string; defaultValue?: string; options?: unknown[] };

async function main() {
  await db.run(sql`PRAGMA foreign_keys = ON`);
  const { handleMcpRequest } = await import('@/app/api/mcp/handler');
  const endpoint = { mcpPath: `/api/mcp/w/${W}`, expectedWorkspaceId: W };

  const now = new Date();
  await db.insert(users).values({ id: userId, name: 'Defaults Tester', email: `${userId}@example.invalid`, role: 'user' });
  await db.insert(workspaces).values({ id: W, name: 'Defaults workspace', billingOwnerId: userId, createdAt: now, updatedAt: now });
  await db.insert(workspaceMembers).values({ workspaceId: W, userId, role: 'owner', createdAt: now });
  const prefix8 = randomBytes(4).toString('hex');
  const secret = randomBytes(32).toString('hex');
  await db.insert(agentTokens).values({
    workspaceId: W, name: `${SUFFIX}-write`, tokenPrefix: prefix8, tokenHash: await bcrypt.hash(secret, 4), scope: 'write',
    createdBy: userId, createdAt: now,
  });
  const token = `rmns_${prefix8}_${secret}`;

  const call = async (name: string, args: object) => {
    const res = await handleMcpRequest(new Request(`http://localhost:3000${endpoint.mcpPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, 'MCP-Protocol-Version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    }), endpoint);
    const json = JSON.parse(await res.text());
    const result = json?.result ?? {};
    return { error: result.isError === true || !!json?.error, text: result.content?.[0]?.text ?? JSON.stringify(json?.error ?? ''), data: result.structuredContent };
  };
  const rowProps = async (rowId: string) =>
    ((await db.select({ properties: pages.properties }).from(pages).where(eq(pages.id, rowId)).limit(1))[0]?.properties ?? {}) as Record<string, unknown>;
  const storedSchema = async (databaseId: string) =>
    ((await db.select({ schema: databases.schema }).from(databases).where(eq(databases.id, databaseId)).limit(1))[0]?.schema ?? []) as Column[];
  const byName = (schema: Column[] | undefined, name: string) => (schema ?? []).find((c) => c.name === name);

  try {
    console.log('create_database with defaults:');
    const statusOptions = [{ value: 'Idea', group: 'todo' }, { value: 'Doing', group: 'in_progress' }, { value: 'Done', group: 'complete' }];
    const made = await call('create_database', {
      name: 'Content ideas',
      schema: [
        { name: 'Stage', type: 'status', options: statusOptions, defaultValue: 'Idea' },
        { name: 'Channel', type: 'select', options: ['Instagram', 'TikTok', 'YouTube'], defaultValue: 'Instagram' },
        { name: 'Notes', type: 'text' },
      ],
    });
    check('is created', !made.error && !!made.data?.databaseId, made.text);
    const dbId: string = made.data?.databaseId;

    const schemaRead = await call('get_database_schema', { databaseId: dbId });
    const stage = byName(schemaRead.data?.schema, 'Stage');
    const channel = byName(schemaRead.data?.schema, 'Channel');
    check('get_database_schema shows each default', stage?.defaultValue === 'Idea' && channel?.defaultValue === 'Instagram', JSON.stringify(schemaRead.data?.schema));

    const badOption = await call('create_database', { name: 'Bad', schema: [{ name: 'Stage', type: 'select', options: ['A', 'B'], defaultValue: 'C' }] });
    check('a default that is not an option is refused, naming the options', badOption.error && /"C"/.test(badOption.text) && /A/.test(badOption.text) && /B/.test(badOption.text), badOption.text);
    const badType = await call('create_database', { name: 'Bad', schema: [{ name: 'Notes', type: 'text', defaultValue: 'x' }] });
    check('a default on a column that takes none is refused', badType.error && /select/.test(badType.text), badType.text);
    const left = await db.select({ id: databases.id }).from(databases).where(eq(databases.name, 'Bad'));
    check('…and nothing was written for either', left.length === 0);

    console.log('\ncreate_page:');
    const plain = await call('create_page', { databaseId: dbId, title: 'Reels: RGB lighting' });
    const plainProps = await rowProps(plain.data?.id);
    check('a row without values gets the defaults', plainProps[stage!.id] === 'Idea' && plainProps[channel!.id] === 'Instagram', JSON.stringify(plainProps));
    const given = await call('create_page', { databaseId: dbId, title: 'Shorts: cable management', properties: { Stage: 'Doing', [channel!.id]: 'YouTube' } });
    const givenProps = await rowProps(given.data?.id);
    check('a value the agent gives wins (by column name or id)', givenProps[stage!.id] === 'Doing' && givenProps[channel!.id] === 'YouTube', JSON.stringify(givenProps));
    const cleared = await call('create_page', { databaseId: dbId, title: 'No channel yet', properties: { Channel: null } });
    const clearedProps = await rowProps(cleared.data?.id);
    check('an explicit null also wins', clearedProps[channel!.id] === null && clearedProps[stage!.id] === 'Idea', JSON.stringify(clearedProps));

    console.log('\nbulk_create_pages:');
    const bulk = await call('bulk_create_pages', { pages: [
      { databaseId: dbId, title: 'Bulk one' },
      { databaseId: dbId, title: 'Bulk two', properties: { Stage: 'Done' } },
    ] });
    const [b1, b2] = await Promise.all((bulk.data?.results ?? []).map((r: { id: string }) => rowProps(r.id)));
    check('rows without values get the defaults', b1?.[stage!.id] === 'Idea' && b1?.[channel!.id] === 'Instagram', JSON.stringify(b1));
    check('a given value wins', b2?.[stage!.id] === 'Done' && b2?.[channel!.id] === 'Instagram', JSON.stringify(b2));

    console.log('\nupdate_database_schema:');
    const set = await call('update_database_schema', { databaseId: dbId, defaults: { Stage: 'Doing' } });
    check('sets the default of an existing column (by name)', !set.error && byName(set.data?.schema, 'Stage')?.defaultValue === 'Doing', set.text);
    const afterSet = await call('create_page', { databaseId: dbId, title: 'After set' });
    check('…and new rows follow it', (await rowProps(afterSet.data?.id))[stage!.id] === 'Doing');
    const clear = await call('update_database_schema', { databaseId: dbId, defaults: { [stage!.id]: null } });
    check('null clears it (by id)', !clear.error && byName(await storedSchema(dbId), 'Stage')?.defaultValue === undefined, clear.text);
    const afterClear = await call('create_page', { databaseId: dbId, title: 'After clear' });
    const afterClearProps = await rowProps(afterClear.data?.id);
    check('…and new rows start empty there', afterClearProps[stage!.id] === undefined && afterClearProps[channel!.id] === 'Instagram', JSON.stringify(afterClearProps));
    const badSet = await call('update_database_schema', { databaseId: dbId, defaults: { Channel: 'Twitch' } });
    check('a default that is not an option is refused', badSet.error && /"Twitch"/.test(badSet.text), badSet.text);
    const badCol = await call('update_database_schema', { databaseId: dbId, defaults: { Nope: 'x' } });
    check('a column that does not exist is refused', badCol.error && /Nope/.test(badCol.text), badCol.text);
    check('…and the schema is unchanged by either', byName(await storedSchema(dbId), 'Channel')?.defaultValue === 'Instagram');
    const added = await call('update_database_schema', { databaseId: dbId, addColumns: [{ name: 'Format', type: 'select', options: ['Reel', 'Story'], defaultValue: 'Reel' }] });
    check('addColumns takes a default', !added.error && byName(added.data?.schema, 'Format')?.defaultValue === 'Reel', added.text);
    const plainAdd = await call('update_database_schema', { databaseId: dbId, addColumns: [{ name: 'Link', type: 'url' }] });
    check('addColumns without one works as before', !plainAdd.error && !!byName(plainAdd.data?.schema, 'Link'), plainAdd.text);

    console.log('\nthe stock database (no schema given):');
    const stock = await call('create_database', { name: 'Tasks' });
    const stockId: string = stock.data?.databaseId;
    const stockRow = await call('create_page', { databaseId: stockId, title: 'Agent task' });
    check('a row the agent creates lands in the first to-do option', (await rowProps(stockRow.data?.id)).status === 'To Do', JSON.stringify(await rowProps(stockRow.data?.id)));
    const stockBulk = await call('bulk_create_pages', { pages: [{ databaseId: stockId, title: 'Bulk agent task' }] });
    check('…in bulk too', (await rowProps(stockBulk.data?.results?.[0]?.id)).status === 'To Do');
    const stockSchema = await call('get_database_schema', { databaseId: stockId });
    check('get_database_schema shows that default on the stock Status column', byName(stockSchema.data?.schema, 'Status')?.defaultValue === 'To Do', JSON.stringify(stockSchema.data?.schema));
  } finally {
    await deleteWorkspaceData(W).catch((e) => console.error('cleanup', W, e));
    await db.delete(users).where(eq(users.id, userId));
  }

  // One rule, not copies: every path that creates rows reads the shared `rowDefaults`.
  console.log('\none rule for every row-creating path:');
  const { readFileSync } = await import('fs');
  const bodyOf = (file: string, fn: string) => {
    const src = readFileSync(file, 'utf8');
    const start = src.indexOf(`export async function ${fn}(`);
    if (start < 0) return '';
    const next = src.indexOf('\nexport ', start + 1);
    return src.slice(start, next < 0 ? undefined : next);
  };
  for (const [file, fn] of [
    ['src/lib/actions/page.ts', 'createPage'],
    ['src/lib/actions/page.ts', 'bulkCreatePages'],
    ['src/lib/services/workspace.ts', 'createPageInWorkspace'],
    ['src/lib/services/workspace.ts', 'createPagesInWorkspaceBulk'],
  ] as const) {
    const body = bodyOf(file, fn);
    check(`${fn} applies rowDefaults`, body.includes('rowDefaults('), body ? undefined : 'function not found');
  }
  check('no second copy of the defaults rule is left', !/col\.defaultValue\)\s*\{\s*\n?\s*(defaults|props)\[col\.id\]/.test(
    readFileSync('src/lib/actions/page.ts', 'utf8') + readFileSync('src/components/features/DatabaseView.tsx', 'utf8') + readFileSync('src/lib/services/workspace.ts', 'utf8'),
  ));

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) process.exit(1);
}

main().then(() => process.exit(0), (error) => {
  console.error(error);
  process.exit(1);
});
