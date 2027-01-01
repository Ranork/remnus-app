'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Search } from 'lucide-react';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { SimpleSelect } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioCard, RadioCards } from '@/components/ui/radio-cards';
import PageIcon from '@/components/features/PageIcon';
import { getAllWorkspaceItems, getWorkspaces, type WorkspaceItemRow } from '@/lib/actions/workspace';
import { getDatabase } from '@/lib/actions/database';
import { getAutostart, getWidget, isDesktopShell, setAutostart, updateWidget, type WidgetMode } from '@/lib/desktop/widgets';
import { WIDGET_OPACITY_MAX, WIDGET_OPACITY_MIN, clampOpacity, widgetPath, widgetQuery, type WidgetCalendarLayout, type WidgetTarget } from '@/lib/desktop/widgetTarget';
import type { DatabaseView as SavedView } from '@/lib/types/views';
import { cn } from '@/lib/cn';

type Workspace = { id: string; name: string };
type View = { id: string; name: string; calendar: boolean };
type Row = { item: WorkspaceItemRow; depth: number };

/** The workspace's items in sidebar order (parents before their children), with depth. */
function treeOrder(items: WorkspaceItemRow[]): Row[] {
  const byParent = new Map<string | null, WorkspaceItemRow[]>();
  const ids = new Set(items.map((i) => i.id));
  for (const item of items) {
    // A parent outside this list (another workspace, trashed) puts the item at the top level.
    const parent = item.parentId && ids.has(item.parentId) ? item.parentId : null;
    const list = byParent.get(parent) ?? [];
    list.push(item);
    byParent.set(parent, list);
  }
  const rows: Row[] = [];
  const walk = (parent: string | null, depth: number) => {
    const children = (byParent.get(parent) ?? []).slice().sort((a, b) => a.sortOrder - b.sortOrder);
    for (const child of children) {
      rows.push({ item: child, depth });
      walk(child.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

/** The sidebar item a target points at (a database target names the database, not its item). */
function itemOf(target: WidgetTarget | null, items: WorkspaceItemRow[]): WorkspaceItemRow | undefined {
  if (!target) return undefined;
  if (target.kind === 'db') return items.find((i) => i.type === 'database' && i.databaseId === target.id);
  return items.find((i) => i.id === target.id);
}

/**
 * What a widget shows — any page, database view or dashboard from the person's
 * workspaces — and, in the desktop app, how see-through it is, where it sits (under or
 * over other windows) and whether Remnus opens with the computer.
 */
export default function WidgetSettingsDialog({
  widgetId,
  target,
  opacity: shownOpacity,
  onOpacityPreview,
  onClose,
}: {
  widgetId: string;
  target: WidgetTarget | null;
  /** The opacity the widget shows now (the saved one until the slider moves). */
  opacity: number;
  /** The slider's value, shown on the widget behind the dialog; null puts the saved one back. */
  onOpacityPreview: (opacity: number | null) => void;
  onClose: () => void;
}) {
  const t = useTranslations('Widgets');
  const locale = useLocale();
  const router = useRouter();
  const desktop = isDesktopShell();
  const [savedOpacity] = useState(shownOpacity);
  const percent = useMemo(() => new Intl.NumberFormat(locale, { style: 'percent' }), [locale]);

  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
  const [items, setItems] = useState<WorkspaceItemRow[] | null>(null);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [views, setViews] = useState<View[] | null>(null);
  const [viewId, setViewId] = useState<string | null>(target?.kind === 'db' ? target.viewId : null);
  // A calendar view: its own layout, or one of the widget's (a row or a list from today).
  const [layout, setLayout] = useState<WidgetCalendarLayout | 'view'>((target?.kind === 'db' && target.layout) || 'view');
  const [mode, setMode] = useState<WidgetMode>('desktop');
  const [autostart, setAutostartState] = useState<boolean | null>(null);
  const [initialAutostart, setInitialAutostart] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  // Everything the person can pick from, and the widget's current settings.
  useEffect(() => {
    let cancelled = false;
    void Promise.all([getWorkspaces(), getAllWorkspaceItems()])
      .then(([ws, all]) => {
        if (cancelled) return;
        const list = ws.map((w) => ({ id: w.id, name: w.name }));
        const usable = all.filter((i) => i.type === 'page' || i.type === 'dashboard' || (i.type === 'database' && i.databaseId));
        const current = itemOf(target, usable);
        setWorkspaces(list);
        setItems(usable);
        setWorkspaceId(current?.workspaceId ?? list[0]?.id ?? null);
        setSelectedId(current?.id ?? null);
      })
      .catch(() => {
        if (!cancelled) {
          setWorkspaces([]);
          setItems([]);
        }
      });
    if (desktop) {
      void getWidget(widgetId).then((info) => !cancelled && info && setMode(info.mode)).catch(() => {});
      void getAutostart()
        .then((on) => {
          if (cancelled) return;
          setAutostartState(on);
          setInitialAutostart(on);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [widgetId, target, desktop]);

  const selected = useMemo(() => items?.find((i) => i.id === selectedId) ?? null, [items, selectedId]);

  // A database's views, for the view choice.
  const selectedDatabaseId = selected?.type === 'database' ? selected.databaseId : null;
  useEffect(() => {
    if (!selectedDatabaseId) {
      setViews(null);
      return;
    }
    let cancelled = false;
    setViews(null);
    getDatabase(selectedDatabaseId)
      .then((db) => {
        if (cancelled) return;
        const list = ((db?.views ?? []) as SavedView[]).map((v) => ({ id: v.id, name: v.name, calendar: v.config?.type === 'calendar' }));
        setViews(list);
        setViewId((prev) => (prev && list.some((v) => v.id === prev) ? prev : (list[0]?.id ?? null)));
      })
      .catch(() => {
        if (!cancelled) setViews([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDatabaseId]);

  const rows = useMemo(() => {
    if (!items || !workspaceId) return [];
    const inWorkspace = items.filter((i) => i.workspaceId === workspaceId);
    const needle = search.trim().toLocaleLowerCase();
    if (needle) {
      return inWorkspace
        .filter((i) => (i.title || '').toLocaleLowerCase().includes(needle))
        .map((item) => ({ item, depth: 0 }));
    }
    return treeOrder(inWorkspace);
  }, [items, workspaceId, search]);

  // Until the views are here, a saved layout is kept as it is.
  const isCalendar = views?.find((v) => v.id === viewId)?.calendar ?? false;
  const nextTarget: WidgetTarget | null = selected
    ? selected.type === 'database' && selected.databaseId
      ? { kind: 'db', id: selected.databaseId, viewId, ...(layout !== 'view' && (isCalendar || !views) ? { layout } : {}) }
      : selected.type === 'dashboard'
        ? { kind: 'dashboard', id: selected.id }
        : { kind: 'page', id: selected.id }
    : target;

  const viewName = views?.find((v) => v.id === viewId)?.name;
  const label = selected
    ? `${selected.title || t('untitled')}${selected.type === 'database' && viewName && (views?.length ?? 0) > 1 ? ` (${viewName})` : ''}`
    : undefined;

  const cancel = () => {
    onOpacityPreview(null);
    onClose();
  };

  const save = async () => {
    setSaving(true);
    setFailed(false);
    const query = widgetQuery(nextTarget);
    try {
      if (desktop) {
        await updateWidget(widgetId, { query, label, mode, opacity: shownOpacity });
        if (autostart !== null && autostart !== initialAutostart) await setAutostart(autostart);
      }
    } catch {
      setFailed(true);
      setSaving(false);
      return;
    }
    onClose();
    if (query !== widgetQuery(target) || shownOpacity !== savedOpacity) {
      router.replace(widgetPath(widgetId, nextTarget, shownOpacity));
    }
  };

  const loading = items === null;

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && cancel()}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{t('settings')}</DialogTitle>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-5">
          <section className="flex flex-col gap-2">
            <h3 className="text-ui font-medium text-fg">{t('contentLabel')}</h3>
            {workspaces && workspaces.length > 1 && (
              <SimpleSelect
                aria-label={t('workspaceLabel')}
                value={workspaceId}
                onValueChange={(id) => {
                  setWorkspaceId(id);
                  setSearch('');
                }}
                options={workspaces.map((w) => ({ value: w.id, label: w.name }))}
                size="sm"
              />
            )}
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-4" aria-hidden />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('searchPlaceholder')}
                aria-label={t('searchPlaceholder')}
                className="pl-8"
              />
            </div>
            <div
              role="listbox"
              aria-label={t('contentLabel')}
              className="max-h-56 overflow-y-auto rounded-control bg-raised p-1 shadow-[inset_0_0_0_1px_var(--color-line)]"
            >
              {loading ? (
                <p className="px-2 py-3 text-ui text-fg-3">{t('loading')}</p>
              ) : rows.length === 0 ? (
                <p className="px-2 py-3 text-ui text-fg-3">{t('noResults')}</p>
              ) : (
                rows.map(({ item, depth }) => {
                  const active = item.id === selectedId;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onClick={() => setSelectedId(item.id)}
                      style={{ paddingLeft: `${0.5 + depth * 0.875}rem` }}
                      className={cn(
                        'flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-control pr-2 text-left text-ui text-fg-2 transition-colors hover:bg-hover',
                        active && 'bg-signal-soft/50 text-fg shadow-[inset_0_0_0_1.5px_var(--color-signal)] hover:bg-signal-soft/50'
                      )}
                    >
                      <PageIcon icon={item.icon} iconColor={item.iconColor} size={14} fallbackType={item.type} />
                      <span className="truncate">{item.title || t('untitled')}</span>
                    </button>
                  );
                })
              )}
            </div>
            {selected?.type === 'database' && views && views.length > 1 && (
              <label className="flex flex-col gap-1.5">
                <span className="text-xs text-fg-3">{t('viewLabel')}</span>
                <SimpleSelect
                  aria-label={t('viewLabel')}
                  value={viewId}
                  onValueChange={setViewId}
                  options={views.map((v) => ({ value: v.id, label: v.name }))}
                  size="sm"
                />
              </label>
            )}
            {selected?.type === 'database' && isCalendar && (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-fg-3">{t('calendarLayoutLabel')}</span>
                <RadioCards value={layout} onValueChange={setLayout} aria-label={t('calendarLayoutLabel')}>
                  <RadioCard size="sm" value="view" title={t('calendarLayoutView')} />
                  <RadioCard size="sm" value="week" title={t('calendarLayoutWeek')} />
                  <RadioCard size="sm" value="list" title={t('calendarLayoutList')} />
                </RadioCards>
              </div>
            )}
          </section>

          {desktop && (
            <section className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="text-ui font-medium text-fg">{t('opacityLabel')}</h3>
                <span className="text-xs text-fg-3 tabular-nums">{percent.format(shownOpacity / 100)}</span>
              </div>
              <input
                type="range"
                min={WIDGET_OPACITY_MIN}
                max={WIDGET_OPACITY_MAX}
                step={5}
                value={shownOpacity}
                aria-label={t('opacityLabel')}
                onChange={(e) => onOpacityPreview(clampOpacity(Number(e.target.value)))}
                className="w-full cursor-pointer accent-signal"
              />
              <p className="text-xs text-fg-3">{t('opacityHint')}</p>
            </section>
          )}

          {desktop && (
            <section className="flex flex-col gap-2">
              <h3 className="text-ui font-medium text-fg">{t('placementLabel')}</h3>
              <RadioCards value={mode} onValueChange={setMode} aria-label={t('placementLabel')}>
                <RadioCard value="desktop" title={t('placementDesktop')} description={t('placementDesktopHint')} />
                <RadioCard value="top" title={t('placementTop')} description={t('placementTopHint')} />
              </RadioCards>
            </section>
          )}

          {desktop && autostart !== null && (
            <label className="flex cursor-pointer items-start gap-2.5">
              <Checkbox checked={autostart} onCheckedChange={(on) => setAutostartState(on === true)} className="mt-0.5" />
              <span className="flex flex-col gap-0.5">
                <span className="text-ui text-fg">{t('autostart')}</span>
                <span className="text-xs text-fg-3">{t('autostartHint')}</span>
              </span>
            </label>
          )}

          {failed && (
            <p role="alert" className="text-xs text-red-400">
              {t('saveFailed')}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={cancel} disabled={saving}>
            {t('cancel')}
          </Button>
          <Button variant="primary" onClick={save} loading={saving} disabled={!nextTarget}>
            {t('save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
