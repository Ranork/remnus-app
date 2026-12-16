import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getSessionAllowingWorkspaceLock } from '@/lib/auth/session';
// Opts in to project windows like the app routes do: every data call below confines itself
// to the window's workspace.
import { getCurrentUserAllowingWorkspaceLock } from '@/lib/auth/session';
import { getDatabase } from '@/lib/actions/database';
import { getPages } from '@/lib/actions/page';
import { getWorkspaceMembers } from '@/lib/actions/auth';
import { getStandalonePageByItemId, getSubItems } from '@/lib/actions/workspace';
import { getDashboardByItemId } from '@/lib/actions/dashboard';
import DatabaseView from '@/components/features/DatabaseView';
import StandalonePageEditor from '@/components/features/StandalonePageEditor';
import DashboardView from '@/components/features/dashboard/DashboardView';
import WidgetFrame from '@/components/features/widget/WidgetFrame';
import { appHrefOf, isSafeId, parseWidgetOpacity, parseWidgetTarget, type WidgetTarget } from '@/lib/desktop/widgetTarget';
import type { DatabaseView as SavedView } from '@/lib/types/views';

type Props = {
  params: Promise<{ widgetId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata() {
  const t = await getTranslations('Widgets');
  return { title: t('windowTitle') };
}

/**
 * `/widget/<widget id>?db=<id>&v=<view id> | ?page=<item id> | ?dashboard=<item id>` — the
 * page a desktop widget window loads, plus `&o=<20–100>`, its background opacity. The query
 * is written by the widget's settings and kept by the desktop shell; nothing here trusts
 * it beyond its shape, and the data reads are the app's own, with the same access checks.
 */
export default async function WidgetPage(props: Props) {
  const { widgetId } = await props.params;
  if (!isSafeId(widgetId)) notFound();

  const searchParams = await props.searchParams;
  const opacity = parseWidgetOpacity(searchParams);

  const session = await getSessionAllowingWorkspaceLock();
  if (!session?.user) return <WidgetFrame widgetId={widgetId} state="signedOut" target={null} opacity={opacity} />;

  const target = parseWidgetTarget(searchParams);
  if (!target) return <WidgetFrame widgetId={widgetId} state="empty" target={null} opacity={opacity} />;

  // "Not found" and "no access" look the same (R10.4): either way the widget asks for
  // something else to show.
  const content = await loadContent(target).catch(() => null);
  if (!content) return <WidgetFrame widgetId={widgetId} state="missing" target={target} opacity={opacity} />;

  return (
    <WidgetFrame
      widgetId={widgetId}
      state="ready"
      target={target}
      opacity={opacity}
      title={content.title}
      subtitle={content.subtitle}
      icon={content.icon}
      iconColor={content.iconColor}
      kind={content.kind}
      href={appHrefOf(target)}
    >
      {content.body}
    </WidgetFrame>
  );
}

type Loaded = {
  title: string;
  /** The view's name, when the database has more than one. */
  subtitle?: string;
  icon: string | null;
  iconColor: string | null;
  kind: 'database' | 'page' | 'dashboard';
  body: React.ReactNode;
};

async function loadContent(target: WidgetTarget): Promise<Loaded | null> {
  if (target.kind === 'db') {
    const [database, pages, user] = await Promise.all([
      getDatabase(target.id),
      getPages(target.id),
      getCurrentUserAllowingWorkspaceLock(),
    ]);
    if (!database) return null;
    const members = database.workspaceId ? await getWorkspaceMembers(database.workspaceId) : [];
    const views = (database.views ?? []) as SavedView[];
    // No view chosen shows the first one, as the database page does.
    const view = views.find((v) => v.id === target.viewId) ?? views[0];
    return {
      title: database.name,
      subtitle: view && views.length > 1 ? view.name : undefined,
      icon: database.icon ?? null,
      iconColor: database.iconColor ?? null,
      kind: 'database',
      // DatabaseView picks the view from `?v=`, which the widget's own query carries.
      body: <DatabaseView database={database} initialPages={pages} members={members} currentUserId={user.id} />,
    };
  }

  if (target.kind === 'page') {
    const [data, subItems, user] = await Promise.all([
      getStandalonePageByItemId(target.id),
      getSubItems(target.id),
      getCurrentUserAllowingWorkspaceLock(),
    ]);
    if (!data?.page) return null;
    return {
      title: data.item.title,
      icon: data.item.icon ?? null,
      iconColor: data.item.iconColor ?? null,
      kind: 'page',
      body: (
        <StandalonePageEditor
          item={data.item}
          page={data.page}
          subItems={subItems}
          isAdmin={user.role === 'admin'}
          provenance={data.provenance}
        />
      ),
    };
  }

  const data = await getDashboardByItemId(target.id);
  if (!data) return null;
  const needsMembers = data.resolved.blocks.some((b) => b.kind === 'database_embed');
  const members = needsMembers ? await getWorkspaceMembers(data.item.workspaceId) : [];
  return {
    title: data.item.title,
    icon: data.item.icon ?? null,
    iconColor: data.item.iconColor ?? null,
    kind: 'dashboard',
    body: <DashboardView item={data.item} resolved={data.resolved} members={members} widget />,
  };
}
