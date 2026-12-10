// Reminder cron: pushes every due calendar reminder to its owner's subscribed browsers
// and installed PWAs (services/reminders.ts → deliverPushReminders).
//
// It has to run often — a reminder goes out at the first run after its time, and one more
// than `DELIVERY_LOOKBACK_MS` (30 min) late is dropped. Each run is cheap when nothing is
// due: one query for the rules of subscribed people, then one indexed range read per rule.
// Idempotent: every delivery is claimed in `reminder_deliveries` before it is sent, so an
// overlapping or repeated run never sends twice.
//
// Authorized like the other crons — `Authorization: Bearer ${CRON_SECRET}`, which Vercel
// attaches automatically when CRON_SECRET is set. Any external scheduler can call it the
// same way. The desktop app does not depend on it: it asks /api/reminders/due itself.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

import { NextRequest, NextResponse } from 'next/server';
import { deliverPushReminders, pruneReminderDeliveries } from '@/lib/services/reminders';

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: 'CRON_SECRET not configured' }, { status: 500 });
  }
  if (req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const now = Date.now();
  const result = await deliverPushReminders(now);
  const pruned = await pruneReminderDeliveries(now).catch(() => -1);
  return NextResponse.json({ ok: true, ...result, deliveriesPruned: pruned });
}
