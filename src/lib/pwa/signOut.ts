'use client';

import { logout } from '@/lib/actions/auth';
import { removeMyPushSubscription } from '@/lib/actions/reminders';
import { dropPushBeforeSignOut } from './push';

/**
 * Sign out from a client control. Drops this browser's reminder subscription first, so a
 * shared or handed-over device stops showing the person's card titles once they sign out.
 */
export async function signOutOfThisDevice(): Promise<void> {
  await dropPushBeforeSignOut(removeMyPushSubscription);
  await logout();
}
