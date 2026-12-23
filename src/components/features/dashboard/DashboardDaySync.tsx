'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { TIME_ZONE_COOKIE } from '@/lib/constants/cookies';
import { localToday } from '@/lib/dateFilters';
import { useToday } from '@/lib/hooks/useToday';

const YEAR = 60 * 60 * 24 * 365;

/**
 * Keeps a dashboard whose blocks filter by "today" on the reader's day. The rows are picked
 * on the server, which learns the device's time zone from a cookie; when the day it counted
 * from is not this device's — the first visit, or midnight passing on an open dashboard —
 * the page is read again. Once per day value, so a browser that keeps no cookies cannot loop.
 */
export default function DashboardDaySync({ renderedDay }: { renderedDay: string }) {
  const router = useRouter();
  const today = useToday();
  const askedFor = useRef<string | null>(null);

  useEffect(() => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone) document.cookie = `${TIME_ZONE_COOKIE}=${encodeURIComponent(zone)}; path=/; max-age=${YEAR}; SameSite=Lax`;
    // `today` is the server's guess during hydration, so the clock is read here.
    const day = localToday();
    if (day === renderedDay || askedFor.current === day) return;
    askedFor.current = day;
    router.refresh();
  }, [today, renderedDay, router]);

  return null;
}
