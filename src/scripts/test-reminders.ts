/**
 * Reminders and notifications, the parts that decide what is sent and when:
 *
 *  - the clock (no database): a date value is a wall-clock time in the rule's zone, a
 *    date-only value is 09:00, DST gaps and repeats resolve sensibly, the lookback and
 *    the rule's creation bound what is due;
 *  - the words: a notification names the card, when, and the calendar;
 *  - Web Push: the RFC 8291 test vector, an encrypt → decrypt round trip, a VAPID token
 *    that verifies with the public key, and the push-service allowlist;
 *  - against a database: which rows are due for whom (members only, done cards skipped,
 *    nothing from before the rule existed) and that a delivery is claimed once per channel;
 *  - card reminders: one card's own time overrides the calendar rule, a muted card stays
 *    silent, a card fires with no rule at all, and an override never sends twice.
 *
 * **Local only.** It writes workspaces and deletes them again; it refuses a non-`file:` URL.
 *
 *   DATABASE_URL="file:local.db" npm run test:reminders
 */
import 'dotenv/config';

import crypto from 'node:crypto';
import Module from 'module';
import { eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { databases, pages, users, workspaceMembers, workspaces } from '@/db/schema';
import {
  candidateDateRange,
  DELIVERY_LOOKBACK_MS,
  fireTimeOf,
  isDue,
  localDateString,
  offsetLabel,
  parseEventTime,
  pickReminderColumn,
} from '@/lib/reminders/schedule';
import { reminderText } from '@/lib/reminders/text';
import { encryptPayload, generateVapidKeys, isAcceptablePushEndpoint, vapidAuthorization } from '@/lib/push/webPush';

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
const iso = (ms: number | undefined) => (ms === undefined ? 'none' : new Date(ms).toISOString());

function clock() {
  console.log('the clock:');
  const ist = 'Europe/Istanbul';
  let e = parseEventTime('2026-12-10T14:30', ist);
  check('a datetime is wall-clock time in the zone', iso(e?.at) === '2026-12-10T11:30:00.000Z' && e?.allDay === false, iso(e?.at));
  e = parseEventTime('2026-12-10', ist);
  check('a date-only value is 09:00 that day', iso(e?.at) === '2026-12-10T06:00:00.000Z' && e?.allDay === true, iso(e?.at));
  e = parseEventTime('2026-12-10T14:30/2026-12-10T16:00', ist);
  check('a range counts from its start', iso(e?.at) === '2026-12-10T11:30:00.000Z', iso(e?.at));
  e = parseEventTime('2026-12-10T14:30:00Z', ist);
  check('a value with its own zone is that exact instant', iso(e?.at) === '2026-12-10T14:30:00.000Z', iso(e?.at));
  e = parseEventTime('2026-12-10T14:30+01:00', ist);
  check('…an offset too', iso(e?.at) === '2026-12-10T13:30:00.000Z', iso(e?.at));
  check('empty, junk and impossible values are nothing', [null, '', 'soon', '2026-13-01', '2026-02-10T25:00', 42].every((v) => parseEventTime(v, ist) === null));

  const ny = 'America/New_York';
  e = parseEventTime('2026-03-08T02:30', ny); // skipped by spring-forward
  check('a time skipped by DST lands just past the gap', iso(e?.at) === '2026-03-08T07:30:00.000Z', iso(e?.at));
  e = parseEventTime('2026-11-01T01:30', ny); // happens twice
  check('a repeated hour is its first occurrence', iso(e?.at) === '2026-11-01T05:30:00.000Z', iso(e?.at));
  e = parseEventTime('2026-07-01T09:00', ny);
  check('summer time is honoured', iso(e?.at) === '2026-07-01T13:00:00.000Z', iso(e?.at));

  const event = parseEventTime('2026-12-10T14:30', ist)!;
  const fire = fireTimeOf(event, 15);
  check('15 minutes before', iso(fire) === '2026-12-10T11:15:00.000Z', iso(fire));
  const created = Date.parse('2026-12-01T00:00:00Z');
  check('due when its time has come', isDue(fire, fire, created) && isDue(fire, fire + 60_000, created));
  check('not before its time', !isDue(fire, fire - 1, created));
  check('not once it is older than the lookback', !isDue(fire, fire + DELIVERY_LOOKBACK_MS + 1, created));
  check('not from before the rule existed', !isDue(fire, fire + 60_000, fire + 1));

  const now = Date.parse('2026-12-10T21:50:00Z'); // 00:50 the next day in Istanbul
  const range = candidateDateRange(now - DELIVERY_LOOKBACK_MS, now, 1440, ist);
  const tomorrowEvent = localDateString(now + 1440 * 60_000, ist);
  check('the prefilter spans the day a reminder can be about', range.lo <= tomorrowEvent && tomorrowEvent <= range.hi, show({ range, tomorrowEvent }));
}

function cardColumn() {
  console.log('\nwhich column a card reminder counts from:');
  const schema = [
    { id: 'title', type: 'text' },
    { id: 'pub', type: 'datetime' },
    { id: 'day', type: 'date' },
  ];
  check('the card\'s own column first', pickReminderColumn(schema, { cardColumnId: 'day', ruleColumnIds: ['pub'], preferred: 'pub' })?.id === 'day');
  check('…else the column the calendar reminder is on', pickReminderColumn(schema, { ruleColumnIds: ['day'], preferred: 'pub' })?.id === 'day');
  check('…else the calendar it was opened from', pickReminderColumn(schema, { preferred: 'day' })?.id === 'day');
  check('…else the first date column; none without one',
    pickReminderColumn(schema)?.id === 'pub' && pickReminderColumn([{ id: 'title', type: 'text' }]) === null);
  check('a column that is not a date never counts', pickReminderColumn(schema, { cardColumnId: 'title' })?.id === 'pub');
}

function words() {
  console.log('\nthe words:');
  const en: Record<string, string> = {
    whenToday: 'Today', whenTomorrow: 'Tomorrow', whenTodayAt: 'Today at {time}', whenTomorrowAt: 'Tomorrow at {time}',
    whenDateAt: '{date} at {time}', notificationBody: '{when} in {database}', untitled: 'Untitled',
    atTime: 'At the start time', minutesBefore: '{count} minutes before', hoursBefore: '{count} hours before', dayBefore: '1 day before',
    onTheDay: 'On the day, at 9:00', dayBeforeAt9: 'The day before, at 9:00', daysBeforeAt9: '{count} days before, at 9:00', weekBeforeAt9: 'A week before, at 9:00',
  };
  const t = (key: string, values?: Record<string, string | number>) =>
    (en[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? `{${k}}`));
  const tz = 'Europe/Istanbul';
  const now = Date.parse('2026-12-10T08:00:00Z');
  let text = reminderText(t, 'en-GB', { title: 'Record the intro', databaseName: 'Content calendar', eventAt: Date.parse('2026-12-10T11:30:00Z'), allDay: false, timezone: tz, now });
  check('today, with the time in the zone', text.title === 'Record the intro' && text.body === 'Today at 14:30 in Content calendar', show(text));
  text = reminderText(t, 'en-GB', { title: ' ', databaseName: 'Streams', eventAt: Date.parse('2026-12-11T06:00:00Z'), allDay: true, timezone: tz, now });
  check('tomorrow, all day, untitled', text.title === 'Untitled' && text.body === 'Tomorrow in Streams', show(text));
  text = reminderText(t, 'en-GB', { title: 'Launch', databaseName: '', eventAt: Date.parse('2026-12-17T07:00:00Z'), allDay: false, timezone: tz, now });
  check('a later day names the date, no calendar name', /^Thu.*17 Dec at 10:00$/.test(text.body), text.body);
  check('choice labels', offsetLabel(t, 'datetime', 0) === 'At the start time' && offsetLabel(t, 'datetime', 15) === '15 minutes before'
    && offsetLabel(t, 'datetime', 120) === '2 hours before' && offsetLabel(t, 'datetime', 1440) === '1 day before'
    && offsetLabel(t, 'date', 0) === 'On the day, at 9:00' && offsetLabel(t, 'date', 2880) === '2 days before, at 9:00'
    && offsetLabel(t, 'date', 10080) === 'A week before, at 9:00');
}

/** RFC 8291 §4 decryption, the receiving browser's side — only to check our encryption. */
function decrypt(body: Buffer, uaKeys: crypto.ECDH, authSecret: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const idlen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);
  const hmac = (k: Buffer, d: Buffer) => crypto.createHmac('sha256', k).update(d).digest();
  const hkdf = (s: Buffer, ikm: Buffer, info: Buffer, n: number) => hmac(hmac(s, ikm), Buffer.concat([info, Buffer.from([1])])).subarray(0, n);
  const ecdh = uaKeys.computeSecret(asPublic);
  const ikm = hkdf(authSecret, ecdh, Buffer.concat([Buffer.from('WebPush: info\0'), uaKeys.getPublicKey(), asPublic]), 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const padded = Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - 16)), decipher.final()]);
  const end = padded.lastIndexOf(2);
  return padded.subarray(0, end);
}

function webPush() {
  console.log('\nWeb Push:');
  const b = (s: string) => Buffer.from(s, 'base64url');

  // RFC 8291 §5 example.
  const sender = crypto.createECDH('prime256v1');
  sender.setPrivateKey(b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'));
  const vector = encryptPayload(
    { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
    Buffer.from('When I grow up, I want to be a watermelon'),
    { senderKeys: sender, salt: b('DGv6ra1nlYgDCS1FRnbzlw') },
  ).toString('base64url');
  const expected = 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN';
  check('matches the RFC 8291 example byte for byte', vector === expected, vector);

  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const auth = crypto.randomBytes(16);
  const payload = { title: 'Record the intro', body: 'Today at 14:30 in Content calendar', url: '/db/a/b', tag: 'reminder-b' };
  const body = encryptPayload({ p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') }, Buffer.from(JSON.stringify(payload)));
  const back = JSON.parse(decrypt(body, ua, auth).toString('utf8'));
  check('what a browser decrypts is what was sent', show(back) === show(payload), show(back));

  const keys = { ...generateVapidKeys(), subject: 'mailto:test@example.invalid' };
  const header = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', keys, Date.parse('2026-12-10T08:00:00Z'));
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
  const claims = m ? JSON.parse(Buffer.from(m[2], 'base64url').toString()) : null;
  const pub = b(keys.publicKey);
  const verifyKey = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  const verified = !!m && crypto.verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key: verifyKey, dsaEncoding: 'ieee-p1363' }, b(m[3]));
  check('the VAPID token verifies with the public key', verified && m?.[4] === keys.publicKey);
  check('…is for the push service origin, under 24 h, with a subject',
    claims?.aud === 'https://fcm.googleapis.com' && claims?.exp - Date.parse('2026-12-10T08:00:00Z') / 1000 <= 86400 && claims?.sub === keys.subject, show(claims));

  check('real push services are accepted', [
    'https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x',
    'https://wns2-par02p.notify.windows.com/w/?token=x', 'https://web.push.apple.com/x',
  ].every(isAcceptablePushEndpoint));
  check('anything else is refused', ![
    'http://fcm.googleapis.com/x', 'https://localhost/x', 'https://169.254.169.254/latest', 'https://fcm.googleapis.com.evil.example/x',
    'https://evilfcm.googleapis.com.example/x', 'https://fcm.googleapis.com:8443/x', 'not a url', 42,
  ].some(isAcceptablePushEndpoint));
}

const SUFFIX = `test-reminders-${Date.now()}`;
const userId = `${SUFFIX}-user`;
const outsiderId = `${SUFFIX}-outsider`;
const WS = `${SUFFIX}-ws`;

async function againstDatabase() {
  await db.run(sql`PRAGMA foreign_keys = ON`);
  const { createDatabaseInWorkspace } = await import('@/lib/services/workspace');
  const { deleteWorkspaceData } = await import('@/lib/services/workspaceDeletion');
  const svc = await import('@/lib/services/reminders');

  const created = new Date('2026-12-01T00:00:00Z');
  await db.insert(users).values([
    { id: userId, name: 'Reminder Tester', email: `${userId}@example.invalid`, role: 'user' },
    { id: outsiderId, name: 'Outsider', email: `${outsiderId}@example.invalid`, role: 'user' },
  ]);
  await db.insert(workspaces).values({ id: WS, name: 'Channel', billingOwnerId: userId, createdAt: created, updatedAt: created });
  await db.insert(workspaceMembers).values({ workspaceId: WS, userId, role: 'viewer', createdAt: created });

  try {
    const cal = await createDatabaseInWorkspace(WS, {
      name: 'Content calendar',
      schema: [
        { name: 'Publish', type: 'datetime' },
        { name: 'Day', type: 'date' },
        { name: 'Stage', type: 'status', options: [{ value: 'Planned', group: 'todo' }, { value: 'Published', group: 'complete' }] },
      ],
    });
    const [dbRow] = await db.select({ schema: databases.schema }).from(databases).where(eq(databases.id, cal.databaseId));
    const schema = dbRow.schema as { id: string; name: string; type: string }[];
    const publish = schema.find((c) => c.name === 'Publish')!;
    const day = schema.find((c) => c.name === 'Day')!;
    const stage = schema.find((c) => c.name === 'Stage')!;

    const row = async (title: string, properties: Record<string, unknown>) => {
      const id = crypto.randomUUID();
      const now = new Date();
      await db.insert(pages).values({ id, databaseId: cal.databaseId, title, properties, createdAt: now, updatedAt: now });
      return id;
    };
    const intro = await row('Record the intro', { [publish.id]: '2026-12-10T14:30', [stage.id]: 'Planned' });
    const done = await row('Already out', { [publish.id]: '2026-12-10T14:30', [stage.id]: 'Published' });
    const later = await row('Next week', { [publish.id]: '2026-12-17T14:30' });
    const allDay = await row('Stream day', { [day.id]: '2026-12-11' });

    console.log('\nwhat is due, and for whom:');
    let threw = false;
    try {
      await svc.upsertReminderRule({ userId, databaseId: cal.databaseId, columnId: stage.id, offsetMinutes: 0, timezone: 'Europe/Istanbul' });
    } catch {
      threw = true;
    }
    check('a rule needs a date column', threw);
    threw = false;
    try {
      await svc.upsertReminderRule({ userId, databaseId: cal.databaseId, columnId: publish.id, offsetMinutes: 7, timezone: 'Europe/Istanbul' });
    } catch {
      threw = true;
    }
    check('…and a time its type offers', threw);

    const rule = await svc.upsertReminderRule({ userId, databaseId: cal.databaseId, columnId: publish.id, offsetMinutes: 15, timezone: 'Europe/Istanbul' });
    await svc.upsertReminderRule({ userId, databaseId: cal.databaseId, columnId: day.id, offsetMinutes: 1440, timezone: 'Europe/Istanbul' });
    // Rules made "in the past" so the clock below can run before now.
    await db.run(sql`UPDATE reminder_rules SET created_at = ${Math.floor(created.getTime() / 1000)} WHERE user_id = ${userId}`);
    const again = await svc.upsertReminderRule({ userId, databaseId: cal.databaseId, columnId: publish.id, offsetMinutes: 15, timezone: 'Europe/Istanbul' });
    check('setting it again replaces, not duplicates', again.id === rule.id);

    const at = (s: string) => Date.parse(s);
    let due = await svc.findDueReminders({ now: at('2026-12-10T11:14:00Z'), channel: 'desktop', userId });
    check('nothing a minute early', due.length === 0, show(due.map((d) => d.title)));
    due = await svc.findDueReminders({ now: at('2026-12-10T11:16:00Z'), channel: 'desktop', userId });
    check('the card is due 15 minutes before (a viewer is reminded too)', due.length === 1 && due[0].pageId === intro, show(due.map((d) => d.title)));
    check('…not the one marked done, not next week', !due.some((d) => d.pageId === done || d.pageId === later));
    due = await svc.findDueReminders({ now: at('2026-12-10T06:05:00Z'), channel: 'desktop', userId });
    check('a date-only card: the day before at 09:00', due.length === 1 && due[0].pageId === allDay && due[0].allDay, show(due.map((d) => d.title)));

    const push = await svc.findDueReminders({ now: at('2026-12-10T11:16:00Z'), channel: 'push' });
    check('the cron ignores people with no push subscription', !push.some((d) => d.userId === userId));

    const first = await svc.claimDelivery(due[0], 'desktop');
    const second = await svc.claimDelivery(due[0], 'desktop');
    const otherChannel = await svc.claimDelivery(due[0], 'push');
    check('a delivery is claimed once per channel', first && !second && otherChannel, show({ first, second, otherChannel }));
    due = await svc.findDueReminders({ now: at('2026-12-10T06:06:00Z'), channel: 'desktop', userId });
    check('…and is not due again on that channel', due.length === 0, show(due.map((d) => d.title)));

    await db.update(pages).set({ properties: { [publish.id]: '2026-12-10T15:30', [stage.id]: 'Planned' } }).where(eq(pages.id, intro));
    due = await svc.findDueReminders({ now: at('2026-12-10T12:16:00Z'), channel: 'desktop', userId });
    check('a card moved to a new time is reminded again', due.length === 1 && due[0].pageId === intro, show(due.map((d) => d.title)));

    await db.insert(workspaceMembers).values({ workspaceId: WS, userId: outsiderId, role: 'member', createdAt: created });
    await svc.upsertReminderRule({ userId: outsiderId, databaseId: cal.databaseId, columnId: publish.id, offsetMinutes: 15, timezone: 'Europe/Istanbul' });
    await db.run(sql`UPDATE reminder_rules SET created_at = ${Math.floor(created.getTime() / 1000)} WHERE user_id = ${outsiderId}`);
    await db.delete(workspaceMembers).where(eq(workspaceMembers.userId, outsiderId));
    due = await svc.findDueReminders({ now: at('2026-12-10T12:16:00Z'), channel: 'desktop', userId: outsiderId });
    check('someone removed from the workspace is not reminded', due.length === 0, show(due.map((d) => d.title)));

    const listed = await svc.listReminderRules(userId);
    check('the settings list names calendar, workspace and column',
      listed.length === 2 && listed.every((r) => r.databaseName === 'Content calendar' && r.workspaceName === 'Channel')
      && listed.some((r) => r.columnName === 'Publish' && r.offsetMinutes === 15), show(listed));

    await svc.updateReminderTimezone(userId, 'Europe/Berlin');
    due = await svc.findDueReminders({ now: at('2026-12-10T14:16:00Z'), channel: 'desktop', userId }); // 15:30 in Berlin = 14:30Z
    check('a new device zone moves the reminder with the person', due.length === 1 && due[0].pageId === intro && due[0].timezone === 'Europe/Berlin', show(due.map((d) => [d.title, d.timezone])));

    const endpoint = 'https://fcm.googleapis.com/fcm/send/test-' + SUFFIX;
    const mine = await svc.savePushSubscription({ userId, endpoint, p256dh: 'keyA', auth: 'authA', locale: 'tr', userAgent: null });
    const stolen = await svc.savePushSubscription({ userId: outsiderId, endpoint, p256dh: 'keyB', auth: 'authB', locale: 'en', userAgent: null });
    check('knowing an endpoint is not enough to take someone else\'s subscription',
      mine && !stolen && (await svc.hasPushSubscription(userId, endpoint)) && !(await svc.hasPushSubscription(outsiderId, endpoint)), show({ mine, stolen }));
    const moved = await svc.savePushSubscription({ userId: outsiderId, endpoint, p256dh: 'keyA', auth: 'authA', locale: 'en', userAgent: null });
    check('the same browser (same keys) signed in by someone else moves to them',
      moved && !(await svc.hasPushSubscription(userId, endpoint)) && (await svc.hasPushSubscription(outsiderId, endpoint)));
    const renewed = await svc.savePushSubscription({ userId: outsiderId, endpoint, p256dh: 'keyC', auth: 'authC', locale: 'en', userAgent: null });
    check('its owner can renew the keys', renewed);

    console.log('\ncard reminders:');
    // The person's zone is Berlin now (UTC+1 in December); the Publish rule is 15 minutes before.
    const berlin = 'Europe/Berlin';
    const cardA = await row('Own time', { [publish.id]: '2026-12-12T10:00' }); // 09:00Z
    const cardB = await row('Muted', { [publish.id]: '2026-12-12T11:00' }); // 10:00Z
    const cardD = await row('Twice?', { [publish.id]: '2026-12-14T10:00' }); // 09:00Z
    const cardE = await row('Done card', { [publish.id]: '2026-12-15T10:00', [stage.id]: 'Published' });
    const cardC = await row('Solo', { [publish.id]: '2026-12-13T10:00' }); // 09:00Z
    const plain = await row('No card reminder', { [publish.id]: '2026-12-13T10:00' });
    const cardIn = (pageId: string) => (list: { pageId: string }[]) => list.some((d) => d.pageId === pageId);

    for (const bad of [
      { pageId: cardA, columnId: stage.id, offsetMinutes: 0 },
      { pageId: cardA, columnId: publish.id, offsetMinutes: 7 },
      { pageId: crypto.randomUUID(), columnId: publish.id, offsetMinutes: 15 },
    ]) {
      threw = false;
      try {
        await svc.setCardReminder({ userId, databaseId: cal.databaseId, timezone: berlin, ...bad });
      } catch {
        threw = true;
      }
      check(`a card reminder is refused: ${bad.columnId === stage.id ? 'not a date column' : bad.offsetMinutes === 7 ? 'a time the type does not offer' : 'a row not in that database'}`, threw);
    }

    const setA = await svc.setCardReminder({ userId, databaseId: cal.databaseId, pageId: cardA, columnId: publish.id, offsetMinutes: 60, timezone: berlin });
    const setA2 = await svc.setCardReminder({ userId, databaseId: cal.databaseId, pageId: cardA, columnId: publish.id, offsetMinutes: 60, timezone: berlin });
    check('setting a card reminder again replaces it', setA.id === setA2.id);
    due = await svc.findDueReminders({ now: at('2026-12-12T08:01:00Z'), channel: 'desktop', userId });
    check('a card\'s own time: due an hour before', due.length === 1 && due[0].pageId === cardA && due[0].source === 'card', show(due.map((d) => [d.title, d.source])));
    due = await svc.findDueReminders({ now: at('2026-12-12T08:46:00Z'), channel: 'desktop', userId });
    check('…and the calendar rule (15 minutes) no longer covers that card', !cardIn(cardA)(due), show(due.map((d) => d.title)));

    await svc.setCardReminder({ userId, databaseId: cal.databaseId, pageId: cardB, columnId: publish.id, offsetMinutes: null, timezone: berlin });
    due = await svc.findDueReminders({ now: at('2026-12-12T09:46:00Z'), channel: 'desktop', userId });
    check('a muted card stays silent while the calendar rule is on', !cardIn(cardB)(due), show(due.map((d) => d.title)));

    const state = await svc.getCardReminderState(userId, cal.databaseId, cardB);
    check('the card page reads its own setting and the calendar rules',
      state.card?.offsetMinutes === null && state.card?.columnId === publish.id
      && state.rules.some((r) => r.columnId === publish.id && r.offsetMinutes === 15), show(state));

    due = await svc.findDueReminders({ now: at('2026-12-14T08:46:00Z'), channel: 'desktop', userId });
    const viaRule = due.find((d) => d.pageId === cardD);
    check('a card with no card reminder follows the calendar rule', !!viaRule && viaRule.source === 'column', show(due.map((d) => d.title)));
    const claimedRule = viaRule ? await svc.claimDelivery(viaRule, 'desktop') : false;
    await svc.setCardReminder({ userId, databaseId: cal.databaseId, pageId: cardD, columnId: publish.id, offsetMinutes: 15, timezone: berlin });
    due = await svc.findDueReminders({ now: at('2026-12-14T08:47:00Z'), channel: 'desktop', userId });
    const claimedCard = viaRule ? await svc.claimDelivery({ userId, pageId: cardD, fireAt: viaRule.fireAt }, 'desktop') : true;
    check('an override at the same time does not send it twice', claimedRule && !cardIn(cardD)(due) && !claimedCard, show({ claimedRule, claimedCard, due: due.map((d) => d.title) }));

    await svc.setCardReminder({ userId, databaseId: cal.databaseId, pageId: cardE, columnId: publish.id, offsetMinutes: 60, timezone: berlin });
    due = await svc.findDueReminders({ now: at('2026-12-15T08:01:00Z'), channel: 'desktop', userId });
    check('a card marked done is skipped by its own reminder too', !cardIn(cardE)(due), show(due.map((d) => d.title)));

    const cards = await svc.listCardReminders(userId);
    check('the settings list names each card, its calendar and column',
      cards.length === 4 && cards.some((c) => c.pageTitle === 'Muted' && c.offsetMinutes === null && c.columnName === 'Publish' && c.databaseName === 'Content calendar'),
      show(cards.map((c) => [c.pageTitle, c.offsetMinutes])));
    const byRow = await svc.listCardRemindersFor(userId, cal.databaseId);
    check('the calendar reads them by row', byRow[cardA]?.offsetMinutes === 60 && byRow[cardB]?.offsetMinutes === null);

    // Re-arming: the calendar rule already announced this card 15 minutes before; picking
    // "30 minutes before" afterwards (a time already past) must not send a second notice.
    const cardF = await row('Re-armed', { [publish.id]: '2026-12-16T10:00' }); // 09:00Z
    due = await svc.findDueReminders({ now: at('2026-12-16T08:46:00Z'), channel: 'desktop', userId });
    const firstF = due.find((d) => d.pageId === cardF);
    const claimedF = firstF ? await svc.claimDelivery(firstF, 'desktop') : false;
    await svc.setCardReminder({ userId, databaseId: cal.databaseId, pageId: cardF, columnId: publish.id, offsetMinutes: 30, timezone: berlin });
    await db.run(sql`UPDATE card_reminders SET created_at = ${Math.floor(at('2026-12-16T08:50:00Z') / 1000)} WHERE page_id = ${cardF}`);
    due = await svc.findDueReminders({ now: at('2026-12-16T08:51:00Z'), channel: 'desktop', userId });
    check('a card time chosen after it passed does not send a second notice', claimedF && !cardIn(cardF)(due), show({ claimedF, due: due.map((d) => d.title) }));
    await svc.deleteCardReminderFor(userId, cardF);

    await svc.deleteCardReminderFor(userId, cardA);
    due = await svc.findDueReminders({ now: at('2026-12-12T08:46:00Z'), channel: 'desktop', userId });
    check('back to the calendar setting: the rule covers the card again', due.some((d) => d.pageId === cardA && d.source === 'column'), show(due.map((d) => d.title)));

    await svc.deleteReminderRuleFor(userId, cal.databaseId, publish.id);
    await svc.setCardReminder({ userId, databaseId: cal.databaseId, pageId: cardC, columnId: publish.id, offsetMinutes: 0, timezone: berlin });
    due = await svc.findDueReminders({ now: at('2026-12-13T09:01:00Z'), channel: 'desktop', userId });
    check('with no calendar rule, only the card with a reminder is due', cardIn(cardC)(due) && !cardIn(plain)(due), show(due.map((d) => d.title)));
    check('…and the person still counts as having reminders', await svc.userHasReminderRules(userId));

    // The outsider was removed from the workspace above but still owns a push subscription.
    await svc.setCardReminder({ userId: outsiderId, databaseId: cal.databaseId, pageId: cardC, columnId: publish.id, offsetMinutes: 0, timezone: berlin });
    due = await svc.findDueReminders({ now: at('2026-12-13T09:01:00Z'), channel: 'desktop', userId: outsiderId });
    const cron = await svc.findDueReminders({ now: at('2026-12-13T09:01:00Z'), channel: 'push' });
    check('a card reminder of someone no longer in the workspace never fires', due.length === 0 && !cron.some((d) => d.userId === outsiderId), show({ due: due.length, cron: cron.length }));
    check('…nor is it listed for them', (await svc.listCardReminders(outsiderId)).length === 0);

    await svc.deleteReminderRule(userId, rule.id);
    check('a removed rule is gone', (await svc.listReminderRules(userId)).length === 1);
  } finally {
    await deleteWorkspaceData(WS);
    await db.delete(users).where(eq(users.id, userId));
    await db.delete(users).where(eq(users.id, outsiderId));
  }
}

async function main() {
  clock();
  cardColumn();
  words();
  webPush();
  await againstDatabase();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
