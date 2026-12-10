// The desktop app's reminder poll (DesktopReminders.tsx). The desktop shell cannot take
// Web Push (its WebView has no push service), so while it runs — the window hides to the
// tray rather than quitting — it asks here once a minute and shows what comes back as a
// system notification through the Tauri notification plugin.
//
// GET ?tz=<IANA zone>. Answers { reminders, hasRules }: the caller's due reminders, already
// claimed for the 'desktop' channel (so a second poll, or a second desktop, does not show
// them again), and whether the person has any rule at all — without one the app polls
// rarely. The zone keeps the rules in step with the device (services/reminders.ts).
//
// A project window's session is refused (reminders are account-wide) — it gets 401 like a
// signed-out caller, and the poller stops.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { getSessionAllowingWorkspaceLock } from '@/lib/auth/session';
import { lockClaimsOf } from '@/lib/auth/workspaceLock';
import { isValidTimeZone } from '@/lib/reminders/schedule';
import { reminderUrl, takeDesktopReminders, updateReminderTimezone, userHasReminderRules } from '@/lib/services/reminders';

export async function GET(req: NextRequest) {
  const session = await getSessionAllowingWorkspaceLock();
  const user = session?.user;
  if (!user?.id || lockClaimsOf(user).workspaceLock) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const tz = req.nextUrl.searchParams.get('tz');
  if (tz && isValidTimeZone(tz)) await updateReminderTimezone(user.id, tz);

  const hasRules = await userHasReminderRules(user.id);
  const due = hasRules ? await takeDesktopReminders(user.id) : [];
  return NextResponse.json(
    {
      hasRules,
      reminders: due.map((d) => ({
        id: `${d.ruleId}:${d.pageId}:${d.fireAt}`,
        title: d.title,
        databaseName: d.databaseName,
        eventAt: d.eventAt,
        allDay: d.allDay,
        timezone: d.timezone,
        url: reminderUrl(d),
      })),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
