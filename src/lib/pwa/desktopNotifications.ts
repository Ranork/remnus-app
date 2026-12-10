// Desktop (Tauri) side of reminder notifications. The desktop WebView has no push
// service, so the app polls /api/reminders/due itself (DesktopReminders.tsx) and shows
// the result through tauri-plugin-notification. The plugin is registered in
// src-tauri/src/lib.rs and `notification:default` is granted to the remote app origin in
// src-tauri/capabilities/default.json, so this needs no desktop release. It is called
// through the raw `invoke` the app already uses (no @tauri-apps/plugin-notification
// package): the plugin's own JS is a thin wrapper over the same commands.

const PREF_KEY = 'remnus.desktopReminders';

export function isTauriShell(): boolean {
  return typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);
}

/** On unless turned off on this device (Settings → Notifications). */
export function desktopRemindersEnabled(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setDesktopRemindersEnabled(on: boolean): void {
  try {
    if (on) localStorage.removeItem(PREF_KEY);
    else localStorage.setItem(PREF_KEY, 'off');
  } catch {
    // Private mode: the setting just doesn't stick.
  }
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const core = await import('@tauri-apps/api/core');
  return core.invoke<T>(cmd, args);
}

/** Asks the OS for permission if it has not been given (macOS asks once; Windows/Linux allow). */
export async function ensureDesktopPermission(): Promise<boolean> {
  try {
    if (await invoke<boolean | null>('plugin:notification|is_permission_granted')) return true;
    const state = await invoke<string>('plugin:notification|request_permission');
    return state === 'granted';
  } catch (err) {
    console.error('[Remnus] notification permission failed:', err);
    return false;
  }
}

export async function showDesktopNotification(title: string, body: string): Promise<boolean> {
  try {
    await invoke('plugin:notification|notify', { options: { title, body } });
    return true;
  } catch (err) {
    console.error('[Remnus] desktop notification failed:', err);
    return false;
  }
}
