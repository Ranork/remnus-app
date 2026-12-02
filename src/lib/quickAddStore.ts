// Quick add's device storage (Mobile PWA phase 2). A capture must never be lost: what is
// being typed is kept as a draft, and a saved note waits in an outbox until the server
// has it — offline, on a failed call, or across a sign-in. Browser-only (localStorage);
// every read survives a missing or broken value, and a full or blocked storage only
// means the copy is not kept, never an error in the page.

export type QuickAddDraft = { text: string; databaseId: string | null };

export type QueuedNote = {
  /** The row's id, chosen here and kept across retries, so a retry never adds a second row. */
  rowId: string;
  databaseId: string;
  text: string;
  createdAt: number;
  /** Set when the server refused it for good; the person edits or discards it. */
  error?: 'view-only' | 'not-found' | 'conflict';
};

const DRAFT_KEY = 'remnus_quick_add_draft_v1';
const OUTBOX_KEY = 'remnus_quick_add_outbox_v1';
const LAST_DB_KEY = 'remnus_quick_add_db';

function read<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked (private mode): nothing more to do here.
  }
}

export function readDraft(): QuickAddDraft {
  const draft = read<Partial<QuickAddDraft> | null>(DRAFT_KEY, null);
  return {
    text: typeof draft?.text === 'string' ? draft.text : '',
    databaseId: typeof draft?.databaseId === 'string' ? draft.databaseId : null,
  };
}

export function writeDraft(draft: QuickAddDraft): void {
  write(DRAFT_KEY, draft);
}

export function readOutbox(): QueuedNote[] {
  const list = read<unknown>(OUTBOX_KEY, []);
  if (!Array.isArray(list)) return [];
  return list.filter(
    (n): n is QueuedNote =>
      !!n && typeof n.rowId === 'string' && typeof n.databaseId === 'string' && typeof n.text === 'string',
  );
}

export function writeOutbox(list: QueuedNote[]): void {
  write(OUTBOX_KEY, list);
}

export function readLastDatabase(): string | null {
  const id = read<unknown>(LAST_DB_KEY, null);
  return typeof id === 'string' ? id : null;
}

export function writeLastDatabase(databaseId: string): void {
  write(LAST_DB_KEY, databaseId);
}

/** Adds a shared text to what is already in the box, without repeating it. */
export function mergeShared(existing: string, shared: string): string {
  if (!shared.trim()) return existing;
  if (!existing.trim()) return shared;
  if (existing.includes(shared.trim())) return existing;
  return `${existing.trimEnd()}\n${shared.trim()}`;
}

/** A v4 UUID; `crypto.randomUUID` needs a secure context (a phone on a LAN address is not). */
export function newRowId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
