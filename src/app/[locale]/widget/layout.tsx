import ClientMessages from '@/i18n/ClientMessages';
import { getSessionAllowingWorkspaceLock } from '@/lib/auth/session';
import { getWorkspaces } from '@/lib/actions/workspace';
import QueryProvider from '@/components/providers/QueryProvider';
import { WorkspaceRoleProvider } from '@/components/providers/WorkspaceRoleContext';
import AccessibilityWidgetOff from '@/components/providers/AccessibilityWidgetOff';
import { Toaster } from '@/components/ui/toast';

// Desktop widget windows (src-tauri/src/widgets.rs): one database view, page or dashboard
// in a small frameless window of the desktop app. Outside the `(app)` group on purpose —
// no sidebar, no tabs, no activity heartbeat (a widget is always "visible" and would
// count as constant use) — but with what the app's content components need: the client
// messages, TanStack Query and the workspace roles that make content read-only for a Viewer.
export default async function WidgetLayout({ children }: { children: React.ReactNode }) {
  const session = await getSessionAllowingWorkspaceLock();
  const workspaces = session?.user ? await getWorkspaces().catch(() => []) : [];

  return (
    <ClientMessages scope="widget">
      {/* The desktop window is clear and the frame paints its own (see-through) desk, so the
          page underneath must not: otherwise the rounded corners and the opacity show the
          body's colour instead of the desktop. */}
      <style>{'html,body{background:transparent!important}'}</style>
      <AccessibilityWidgetOff />
      <Toaster />
      <QueryProvider>
        <WorkspaceRoleProvider
          roles={Object.fromEntries(workspaces.map((w) => [w.id, w.role]))}
          isAdmin={session?.user?.role === 'admin'}
        >
          {children}
        </WorkspaceRoleProvider>
      </QueryProvider>
    </ClientMessages>
  );
}
