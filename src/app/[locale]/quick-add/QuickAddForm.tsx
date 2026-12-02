'use client';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowUpRight, Check, CloudOff, Database as DatabaseIcon, RotateCw } from 'lucide-react';
import Link from '@/components/ui/link';
import { Button, buttonVariants } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import { SimpleSelect } from '@/components/ui/select';
import { EmptyState } from '@/components/ui/empty-state';
import { RemnusMark } from '@/components/ui/remnus-mark';
import { Toaster, toast } from '@/components/ui/toast';
import { ConfirmDialog } from '@/components/features/ConfirmDialog';
import PageIcon from '@/components/features/PageIcon';
import { quickAddRow } from '@/lib/actions/quickAdd';
import type { QuickAddTarget } from '@/lib/services/quickAdd';
import { composeShared, splitCapture, QUICK_ADD_MAX_CHARS } from '@/lib/quickAddText';
import {
  mergeShared,
  newRowId,
  readDraft,
  readLastDatabase,
  readOutbox,
  writeDraft,
  writeLastDatabase,
  writeOutbox,
  type QueuedNote,
} from '@/lib/quickAddStore';
import {
  detectInstallPlatform,
  getInstallPromptStatus,
  getServerInstallPromptStatus,
  subscribeInstallPrompt,
  triggerInstallPrompt,
} from '@/lib/pwa/installPrompt';
import { cn } from '@/lib/cn';

const LOGIN_HREF = `/login?callbackUrl=${encodeURIComponent('/quick-add')}`;

function subscribeOnline(onChange: () => void) {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

type Saved = { rowId: string; databaseId: string; title: string };

export default function QuickAddForm({
  targets,
  shared,
  activeWorkspaceId,
}: {
  targets: QuickAddTarget[];
  shared: { title: string | null; text: string | null; url: string | null };
  activeWorkspaceId: string | null;
}) {
  const t = useTranslations('QuickAdd');
  const [text, setText] = useState('');
  const [databaseId, setDatabaseId] = useState<string | null>(null);
  const [outbox, setOutbox] = useState<QueuedNote[]>([]);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastSaved, setLastSaved] = useState<Saved | null>(null);
  const [discardId, setDiscardId] = useState<string | null>(null);
  const [standalone, setStandalone] = useState(true);
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const flushing = useRef(false);

  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const installStatus = useSyncExternalStore(subscribeInstallPrompt, getInstallPromptStatus, getServerInstallPromptStatus);

  const targetById = useMemo(() => new Map(targets.map((tg) => [tg.databaseId, tg])), [targets]);
  const manyWorkspaces = useMemo(() => new Set(targets.map((tg) => tg.workspaceId)).size > 1, [targets]);
  const options = useMemo(
    () =>
      targets.map((tg) => ({
        value: tg.databaseId,
        icon: <PageIcon icon={tg.icon} iconColor={tg.iconColor} size={15} fallbackType="database" />,
        label: manyWorkspaces ? (
          <>
            {tg.title} <span className="text-fg-4">{tg.workspaceName}</span>
          </>
        ) : (
          tg.title
        ),
      })),
    [targets, manyWorkspaces],
  );

  // Sends the queued notes, oldest first. Stops at the first one that fails for want of a
  // connection (it stays queued; `online` or the next visit tries again); a note the
  // server refuses for good is marked, for the person to edit or discard.
  const flush = useCallback(async () => {
    if (flushing.current) return;
    flushing.current = true;
    setSaving(true);
    try {
      for (const note of readOutbox().filter((n) => !n.error)) {
        if (!navigator.onLine) break;
        let result: Awaited<ReturnType<typeof quickAddRow>>;
        try {
          result = await quickAddRow({ rowId: note.rowId, databaseId: note.databaseId, text: note.text });
        } catch {
          toast({ tone: 'error', title: t('failedTitle'), description: t('failedBody') });
          break;
        }
        if (result.ok) {
          const rest = readOutbox().filter((n) => n.rowId !== note.rowId);
          writeOutbox(rest);
          setOutbox(rest);
          setLastSaved({ rowId: result.rowId, databaseId: result.databaseId, title: result.title });
          continue;
        }
        if (result.reason === 'signed-out') {
          // The note waits in the outbox; sign in and come back to send it.
          window.location.assign(LOGIN_HREF);
          return;
        }
        const error: QueuedNote['error'] =
          result.reason === 'view-only' ? 'view-only' : result.reason === 'not-found' ? 'not-found' : 'conflict';
        const marked = readOutbox().map((n) => (n.rowId === note.rowId ? { ...n, error } : n));
        writeOutbox(marked);
        setOutbox(marked);
      }
    } finally {
      flushing.current = false;
      setSaving(false);
    }
  }, [t]);

  // Restore the device's draft and outbox, fold in what the share sheet sent, pick the
  // database (the draft's, the last one used here, else one in the open workspace).
  useEffect(() => {
    const draft = readDraft();
    const composed = composeShared(shared);
    const startText = mergeShared(draft.text, composed);
    if (shared.title || shared.text || shared.url) {
      // A reload must not paste the shared text in a second time.
      window.history.replaceState(null, '', '/quick-add');
    }
    const valid = (id: string | null) => (id && targetById.has(id) ? id : null);
    const startDb =
      valid(draft.databaseId) ??
      valid(readLastDatabase()) ??
      targets.find((tg) => tg.workspaceId === activeWorkspaceId)?.databaseId ??
      targets[0]?.databaseId ??
      null;
    // One-time restore from device storage, which the server cannot read.
    setText(startText);
    setDatabaseId(startDb);
    setOutbox(readOutbox());
    setStandalone(
      window.matchMedia('(display-mode: standalone)').matches ||
        (navigator as Navigator & { standalone?: boolean }).standalone === true,
    );
    setReady(true);
    // Put the caret at the start, where the idea goes (a shared link waits below it).
    requestAnimationFrame(() => {
      const el = textRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(0, 0);
    });
    if (navigator.onLine && readOutbox().some((n) => !n.error)) void flush();
    // Mount only: `shared` is this visit's share, consumed once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the draft on the device as it is typed.
  useEffect(() => {
    if (ready) writeDraft({ text, databaseId });
  }, [ready, text, databaseId]);

  // Back online: send what waited.
  useEffect(() => {
    const onOnline = () => void flush();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [flush]);

  const save = () => {
    const { title } = splitCapture(text);
    if (!title) {
      toast({ tone: 'error', title: t('emptyText') });
      textRef.current?.focus();
      return;
    }
    if (!databaseId || !targetById.has(databaseId)) {
      toast({ tone: 'error', title: t('chooseDatabase') });
      return;
    }
    const note: QueuedNote = { rowId: newRowId(), databaseId, text, createdAt: Date.now() };
    const list = [...readOutbox(), note];
    writeOutbox(list);
    setOutbox(list);
    writeLastDatabase(databaseId);
    // The box empties at once, ready for the next idea; the note is safe in the outbox.
    setText('');
    writeDraft({ text: '', databaseId });
    setLastSaved(null);
    textRef.current?.focus({ preventScroll: true });
    if (!navigator.onLine) {
      toast({ tone: 'error', title: t('offlineTitle'), description: t('offlineBody') });
      return;
    }
    void flush();
  };

  const editQueued = (note: QueuedNote) => {
    if (text.trim()) {
      toast({ title: t('editBusy') });
      return;
    }
    const rest = readOutbox().filter((n) => n.rowId !== note.rowId);
    writeOutbox(rest);
    setOutbox(rest);
    setText(note.text);
    if (targetById.has(note.databaseId) && note.error !== 'view-only' && note.error !== 'not-found') {
      setDatabaseId(note.databaseId);
    }
    textRef.current?.focus();
  };

  const discardQueued = (rowId: string) => {
    const rest = readOutbox().filter((n) => n.rowId !== rowId);
    writeOutbox(rest);
    setOutbox(rest);
    setDiscardId(null);
  };

  const platform = ready ? detectInstallPlatform() : 'desktop';
  const savedTarget = lastSaved ? targetById.get(lastSaved.databaseId) : undefined;
  const waiting = outbox.some((n) => !n.error);

  return (
    <div className="safe-top flex min-h-dvh flex-col bg-desk text-fg-2">
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2 text-fg">
          <RemnusMark className="size-5 shrink-0" />
          <h1 className="truncate text-sm font-semibold">{t('heading')}</h1>
        </div>
        <Link
          href="/app"
          className={buttonVariants({ variant: 'ghost', size: 'sm', className: '-mr-2 pointer-coarse:h-11' })}
        >
          {t('openApp')}
          <ArrowUpRight />
        </Link>
      </header>

      <main className="flex flex-1 flex-col items-center px-3 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:px-6 sm:pt-4">
        <div className="flex w-full max-w-xl flex-col gap-3">
          {targets.length === 0 ? (
            <div className="rounded-surface bg-sheet shadow-sheet">
              <EmptyState icon={<DatabaseIcon />} title={t('noTargetsTitle')} description={t('noTargetsBody')} />
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                save();
              }}
              className="flex flex-col gap-3 rounded-surface bg-sheet p-3 shadow-sheet sm:p-4"
            >
              <SimpleSelect
                aria-label={t('databaseLabel')}
                value={databaseId}
                onValueChange={setDatabaseId}
                options={options}
                placeholder={t('databasePlaceholder')}
                className="w-full data-[size=default]:h-11 data-[size=default]:text-base"
              />
              <Textarea
                ref={textRef}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    save();
                  }
                }}
                aria-label={t('textLabel')}
                placeholder={t('placeholder')}
                maxLength={QUICK_ADD_MAX_CHARS}
                rows={6}
                className="min-h-40 resize-none px-3 py-2.5 text-base leading-relaxed"
              />
              <p className="text-xs text-fg-3">{t('lead')}</p>
              <Button type="submit" variant="primary" size="lg" loading={saving} className="h-11 w-full text-base">
                {t('save')}
              </Button>
              {!online && (
                <p role="status" className="flex items-center gap-1.5 text-xs text-fg-3">
                  <CloudOff size={14} aria-hidden />
                  {t('offlineTitle')}
                </p>
              )}
            </form>
          )}

          {lastSaved && (
            <div role="status" className="flex items-center gap-3 rounded-surface bg-sheet py-2 pr-2 pl-4 shadow-sheet">
              <Check size={18} className="shrink-0 text-green-400" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-fg">{lastSaved.title}</p>
                {savedTarget && (
                  <p className="truncate text-xs text-fg-3">{t('savedTitle', { database: savedTarget.title })}</p>
                )}
              </div>
              <Link
                href={`/db/${lastSaved.databaseId}/${lastSaved.rowId}`}
                className={buttonVariants({ variant: 'secondary', size: 'sm', className: 'shrink-0 pointer-coarse:h-11 pointer-coarse:px-4' })}
              >
                {t('open')}
              </Link>
            </div>
          )}

          {outbox.length > 0 && (
            <section className="rounded-surface bg-sheet p-3 shadow-sheet sm:p-4" aria-live="polite">
              <div className="mb-2 flex items-center justify-between gap-3">
                <h2 className="text-sm font-medium text-fg">{t('outboxTitle', { count: outbox.length })}</h2>
                {waiting && online && (
                  <Button variant="ghost" size="sm" onClick={() => void flush()} loading={saving} className="pointer-coarse:h-11">
                    <RotateCw />
                    {t('retry')}
                  </Button>
                )}
              </div>
              <ul className="flex flex-col divide-y divide-line">
                {outbox.map((note) => (
                  <li key={note.rowId} className="flex items-center gap-2 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm text-fg">{splitCapture(note.text).title || '…'}</p>
                      <p className={cn('truncate text-xs', note.error ? 'text-red-400' : 'text-fg-3')}>
                        {note.error === 'view-only'
                          ? t('outboxViewOnly')
                          : note.error === 'not-found'
                            ? t('outboxNotFound')
                            : note.error === 'conflict'
                              ? t('outboxConflict')
                              : t('outboxWaiting')}
                      </p>
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => editQueued(note)} className="pointer-coarse:h-11">
                      {t('edit')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setDiscardId(note.rowId)}
                      className="text-red-400 hover:text-red-400 pointer-coarse:h-11"
                    >
                      {t('discard')}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {ready && !standalone && platform === 'ios' && (
            <p className="px-1 text-xs leading-relaxed text-fg-3">{t('installIos')}</p>
          )}
          {ready && !standalone && installStatus === 'available' && (
            <Button variant="secondary" onClick={() => void triggerInstallPrompt()} className="self-start pointer-coarse:h-11">
              {t('installAndroid')}
            </Button>
          )}
        </div>
      </main>

      <Toaster />
      {discardId && (
        <ConfirmDialog
          title={t('discardConfirmTitle')}
          description={t('discardConfirmBody')}
          confirmLabel={t('discard')}
          cancelLabel={t('cancel')}
          onConfirm={() => discardQueued(discardId)}
          onCancel={() => setDiscardId(null)}
        />
      )}
    </div>
  );
}
