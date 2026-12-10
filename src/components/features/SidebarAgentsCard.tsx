'use client';
import { useCallback, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { Bot, ChevronDown, ChevronUp } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/cn';
import type { AgentPresence } from '@/lib/agentPresence';
import type { AgentMetrics } from '@/lib/services/agentMetrics';
import { SidebarSavings, useSavingsCardMode } from './AgentSavingsCard';
import { AgentPresenceLine, AgentPresenceRows, usePresenceView } from './AgentPresence';

/**
 * Whether the sidebar's agents card is folded to one row. A per-browser choice like the
 * savings panel's size (`remnus_savings_card`); until the person picks, the mobile drawer
 * starts folded (the card would otherwise eat the drawer) and the desktop sidebar open.
 * One key for both copies of the sidebar, kept in step live through the same event.
 */
const AGENTS_CARD_KEY = 'remnus_agents_card';
const AGENTS_CARD_EVENT = 'remnus:agents-card';
type AgentsCardState = 'expanded' | 'collapsed';

// Kept for this page when storage is unavailable (private mode, blocked storage).
let memoryState: AgentsCardState | null = null;

function readAgentsCardState(): AgentsCardState | null {
  try {
    const value = localStorage.getItem(AGENTS_CARD_KEY);
    if (value === 'expanded' || value === 'collapsed') return value;
  } catch { /* fall back to this page's choice */ }
  return memoryState;
}

function subscribeAgentsCard(onChange: () => void) {
  window.addEventListener(AGENTS_CARD_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(AGENTS_CARD_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

/**
 * The stored choice through `useSyncExternalStore`: the server render and hydration use
 * the default (no mismatch), and a copy mounted later on the client (the drawer) reads
 * the choice on its first render, so it never opens and then snaps shut.
 */
export function useAgentsCardCollapsed(defaultCollapsed: boolean): [boolean, (collapsed: boolean) => void] {
  const stored = useSyncExternalStore(subscribeAgentsCard, readAgentsCardState, () => null);
  const collapsed = stored ? stored === 'collapsed' : defaultCollapsed;
  const setCollapsed = useCallback((next: boolean) => {
    memoryState = next ? 'collapsed' : 'expanded';
    try { localStorage.setItem(AGENTS_CARD_KEY, memoryState); } catch { /* kept for this page only */ }
    window.dispatchEvent(new Event(AGENTS_CARD_EVENT));
  }, []);
  return [collapsed, setCollapsed];
}

/**
 * The agents card: a small sheet on the desk holding what the agents saved (the
 * number that says what Remnus is for should not be a footnote) and the AI Agents
 * entry — the one account-level row kept outside the account menu, because it is
 * what the product is for. Everything on it opens the same modal with one hover
 * (Hakan, 2026-09-30). Since U4 the savings panel carries its own controls (shrink
 * to a row, hide), and a button cannot hold buttons, so the card is a frame of
 * three click targets: presence, savings and the AI Agents row — the last is the
 * card's one keyboard stop, the other two stay out of the tab order. Savings are
 * workspace-scoped in a project window (content data the lock allows); the AI
 * Agents row is account-level (tokens span every workspace) and not rendered there,
 * so the card is just the figure, not clickable. A project window with nothing to
 * show renders no card.
 *
 * Presence rides at the top of the same card (V2 R8.8): who is working, their last
 * call, who worked here lately.
 *
 * The card folds to one thin row (bot, label, a live dot while an agent works, the
 * badge) with its own toggle — a separate keyboard stop after the AI Agents row. Open,
 * the toggle only shows on hover or focus (touch screens always show it), so the open
 * card looks as it always has. The toggle stays the same element in both forms, so
 * keyboard focus survives the fold.
 */
export default function SidebarAgentsCard({
  isProjectWindow,
  inMobileDrawer,
  presence,
  hiddenWorkspaceIds,
  workspaceId,
  savingsMetrics,
  agentTokenCount,
  onOpenAgents,
}: {
  isProjectWindow: boolean;
  /** This copy of the sidebar sits in the mobile drawer: folded until the person opens it. */
  inMobileDrawer: boolean;
  presence: AgentPresence;
  hiddenWorkspaceIds?: Set<string>;
  /** The active workspace; confines savings to it in a project window. */
  workspaceId: string;
  savingsMetrics: AgentMetrics | null;
  /** null = not loaded yet (no nudge flash). */
  agentTokenCount: number | null;
  onOpenAgents: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const t = useTranslations('Workspace');
  const [collapsed, setCollapsed] = useAgentsCardCollapsed(inMobileDrawer);
  const view = usePresenceView(presence, isProjectWindow ? undefined : hiddenWorkspaceIds);
  const [savingsMode] = useSavingsCardMode();

  // A project window shows only presence and savings; with neither there is no card.
  if (isProjectWindow) {
    const hasSavings = !!savingsMetrics && savingsMetrics.savedBytes > 0 && savingsMode !== 'hidden';
    if (!view.visible && !hasSavings) return null;
  }

  const toggleLabel = collapsed ? t('agentsCardExpand') : t('agentsCardCollapse');
  const toggle = (
    <Tooltip content={toggleLabel}>
      <button
        type="button"
        onClick={(e) => {
          // A mouse click leaves no focus behind (the same reason as the card's rows).
          if (e.detail > 0) e.currentTarget.blur();
          setCollapsed(!collapsed);
        }}
        aria-label={toggleLabel}
        aria-expanded={!collapsed}
        className={cn(
          'flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-control text-fg-3 transition-colors hover:bg-hover hover:text-fg [&_svg]:size-3.5',
          !collapsed &&
            'absolute right-2 bottom-2 bg-sheet opacity-0 shadow-lift transition-opacity group-hover/agents:opacity-100 group-focus-within/agents:opacity-100 pointer-coarse:opacity-100',
        )}
      >
        {collapsed ? <ChevronUp /> : <ChevronDown />}
      </button>
    </Tooltip>
  );

  // The folded card: one row of 32 px (p-0.5 around a 28 px row).
  const foldedCard = 'flex items-center gap-0.5 p-0.5';

  if (isProjectWindow) {
    return (
      <div
        className={cn(
          'group/agents relative shrink-0 mx-2 mb-1 rounded-surface bg-sheet/70 shadow-lift',
          collapsed ? foldedCard : 'p-1',
        )}
      >
        {collapsed ? (
          <span className="flex h-7 min-w-0 flex-1 items-center gap-2 px-1.5">
            {view.visible ? (
              <AgentPresenceLine presence={presence} />
            ) : (
              <>
                <Bot size={16} className="shrink-0 text-fg-3" />
                <span className="min-w-0 truncate text-sm text-fg-2">{t('myAgents')}</span>
              </>
            )}
          </span>
        ) : (
          <>
            <AgentPresenceRows presence={presence} />
            <SidebarSavings workspaceId={workspaceId} metrics={savingsMetrics} canHide={false} />
          </>
        )}
        {toggle}
      </div>
    );
  }

  const nudgeDot = agentTokenCount === 0 && (
    <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-signal ring-2 ring-sheet" />
  );
  const badge =
    agentTokenCount !== null && agentTokenCount > 0 ? (
      <Badge variant="neutral" size="sm" className="ml-auto">{agentTokenCount}</Badge>
    ) : agentTokenCount === 0 ? (
      <Badge variant="solid" size="sm" className="ml-auto">{t('agentsConnectNudge')}</Badge>
    ) : null;

  return (
    <div
      className={cn(
        'group/agents relative shrink-0 mx-2 mb-1 rounded-surface bg-sheet/70 shadow-lift transition-colors hover:bg-sheet',
        collapsed ? foldedCard : 'p-1',
      )}
    >
      {collapsed ? (
        <button
          type="button"
          onClick={onOpenAgents}
          className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control px-2 text-left text-sm text-fg-2 transition-colors group-hover/agents:text-fg"
        >
          <span className="relative shrink-0">
            <Bot size={16} className="text-fg-3" />
            {nudgeDot}
          </span>
          <span className="truncate">{t('myAgents')}</span>
          {/* The presence rows are folded away; a steady dot still says an agent is at work. */}
          {view.live && (
            <Tooltip content={t('presenceWorking')}>
              <span role="img" aria-label={t('presenceWorking')} className="flex size-4 shrink-0 items-center justify-center">
                <span aria-hidden className="size-1.5 rounded-full bg-signal" />
              </span>
            </Tooltip>
          )}
          {badge}
        </button>
      ) : (
        <>
          <button type="button" tabIndex={-1} onClick={onOpenAgents} className="block w-full cursor-pointer text-left empty:hidden">
            <AgentPresenceRows presence={presence} hiddenWorkspaceIds={hiddenWorkspaceIds} />
          </button>
          <SidebarSavings metrics={savingsMetrics} onOpenDetail={onOpenAgents} />
          <button
            type="button"
            onClick={onOpenAgents}
            // Room for the fold toggle at the row's end while it shows (hover, focus, touch).
            className="flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-control px-2 text-left text-sm text-fg-2 transition-colors group-hover/agents:text-fg group-hover/agents:pr-8 group-focus-within/agents:pr-8 pointer-coarse:pr-8"
          >
            <span className="relative shrink-0">
              <Bot size={16} className="text-fg-3" />
              {nudgeDot}
            </span>
            <span className="truncate">{t('myAgents')}</span>
            {badge}
          </button>
        </>
      )}
      {toggle}
    </div>
  );
}
