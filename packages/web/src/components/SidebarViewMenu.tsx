// The sidebar's filter dropdown (spec/14 § Sidebar §1b): All, Unread, a state,
// or Batch. Each option sets exactly one of the three underlying pieces of state
// (lib/sidebarView.ts), so two filters can never stack. Below them, "Put away"
// lists the lifecycle views (spec/14 § Lifecycle views): pages in the main panel,
// not filters, so choosing one never changes the trigger. A count not known yet
// draws no number, never a 0, which would read as an empty section.

import type { JSX } from 'react';
import { Archive, ChevronDown, Clock, EyeOff, Zap } from 'lucide-react';
import { SECTION_VIEWS, VIEW_KINDS, type ViewKind } from '@patch/wire';
import { useChatStore } from '../stores/chatStore.js';
import type { SectionCounts } from '../stores/types.js';
import { useBatchStore, useBatchView } from '../stores/batchStore.js';
import { useExperimental } from '../stores/preferencesStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useAnchoredMenu } from '../lib/useAnchoredMenu.js';
import { openClicks } from '../lib/useOpenable.js';
import { hrefOf } from '../layout/url.js';
import { shortcutTitle, useActionGlyphs } from '../lib/shortcuts.js';
import { DeleteIcon } from './icons.js';
import {
  applySidebarView,
  sidebarViewFrom,
  sidebarViewTriggerLabel,
  SIDEBAR_VIEW_OPTIONS,
  type SidebarView,
} from '../lib/sidebarView.js';

const PUT_AWAY_ICONS: Record<ViewKind, JSX.Element> = {
  hidden: <EyeOff size={14} aria-hidden />,
  archived: <Archive size={14} aria-hidden />,
  snoozed: <Clock size={14} aria-hidden />,
  deleted: <DeleteIcon size={14} />,
  automations: <Zap size={14} aria-hidden />,
};

/** The put-away sections worth listing: those with something in them, and Snoozed always. */
function usePutAwayKinds(): { kinds: ViewKind[]; counts: SectionCounts | null } {
  const counts = useChatStore((s) => s.sectionCounts);
  return {
    kinds: VIEW_KINDS.filter((k) => k === 'snoozed' || counts === null || counts[k] > 0),
    counts,
  };
}

/** True while some put-away section has chats, or its counts are not known yet. */
export function useAnyPutAway(): boolean {
  const counts = useChatStore((s) => s.sectionCounts);
  return counts === null || VIEW_KINDS.some((k) => counts[k] > 0);
}

export function SidebarViewMenu(): JSX.Element {
  const { open, toggle, close, triggerRef, menuRef } = useAnchoredMenu();

  const experimental = useExperimental('experimentalBatch');
  const { shown: batchShown } = useBatchView();
  const setMode = useBatchStore((s) => s.setMode);
  const attentionOnly = useUiStore((s) => s.attentionOnly);
  const setAttentionOnly = useUiStore((s) => s.setAttentionOnly);
  const stateFilter = useUiStore((s) => s.stateFilter);
  const setStateFilter = useUiStore((s) => s.setStateFilter);

  const { kinds: putAway, counts } = usePutAwayKinds();
  const archiveChord = useActionGlyphs('toggleArchived');

  const view = sidebarViewFrom(batchShown, attentionOnly, stateFilter);

  function choose(next: SidebarView): void {
    applySidebarView(next, {
      setBatchMode: (on) => setMode(on ? 'batch' : 'regular'),
      setAttentionOnly,
      setStateFilter,
    });
    close();
  }

  return (
    <div className="sidebar-view-menu" data-testid="sidebar-view-menu">
      <button
        type="button"
        ref={triggerRef}
        className={`sidebar-view-trigger ${view !== 'all' ? 'active' : ''}`}
        data-testid="sidebar-view-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={toggle}
      >
        <span className="sidebar-view-trigger-label">{sidebarViewTriggerLabel(view)}</span>
        <ChevronDown size={14} aria-hidden className="sidebar-view-caret" />
      </button>
      {open ? (
        <div
          className="menu sidebar-view-popup"
          data-testid="sidebar-view-popup"
          role="listbox"
          aria-label="Sidebar view"
          ref={menuRef}
        >
          <div className="sidebar-view-group-label">Show</div>
          {SIDEBAR_VIEW_OPTIONS.filter((opt) => experimental || opt.value !== 'batch').map(
            (opt) => (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={opt.value === view}
                className={`menu-item sidebar-view-option ${opt.value === view ? 'selected' : ''}`}
                data-testid={`sidebar-view-option-${opt.value}`}
                onClick={() => choose(opt.value)}
              >
                <span className="sidebar-view-option-label">{opt.label}</span>
                {opt.value === view ? (
                  <span className="sidebar-view-option-check" aria-hidden>
                    ✓
                  </span>
                ) : null}
              </button>
            ),
          )}
          <div className="menu-sep" role="separator" />
          <div className="sidebar-view-group-label">Put away</div>
          {putAway.map((kind) => {
            const ref = { kind: 'lifecycle', section: kind } as const;
            const title = SECTION_VIEWS[kind].title;
            const count = counts?.[kind];
            const clicks = openClicks(ref);
            return (
              <a
                key={kind}
                href={hrefOf(ref)}
                className="menu-item sidebar-view-option"
                data-testid={`put-away-${kind}`}
                title={
                  kind === 'archived' && archiveChord ? shortcutTitle(title, archiveChord) : title
                }
                onClick={(e) => {
                  clicks.onClick(e);
                  close();
                }}
                onAuxClick={clicks.onAuxClick}
              >
                {PUT_AWAY_ICONS[kind]}
                <span className="sidebar-view-option-label">{title}</span>
                {count === undefined ? null : <span className="sidebar-view-count">{count}</span>}
              </a>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
