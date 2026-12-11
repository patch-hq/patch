// The sidebar's filter dropdown (spec/14 § Sidebar §1b): All, Unread, a state,
// or Batch. Each option sets exactly one of the three underlying pieces of state
// (lib/sidebarView.ts), so two filters can never stack.

import type { JSX } from 'react';
import { ChevronDown } from 'lucide-react';
import { useBatchStore, useBatchView } from '../stores/batchStore.js';
import { useExperimental } from '../stores/preferencesStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useAnchoredMenu } from '../lib/useAnchoredMenu.js';
import {
  applySidebarView,
  sidebarViewFrom,
  sidebarViewTriggerLabel,
  SIDEBAR_VIEW_OPTIONS,
  type SidebarView,
} from '../lib/sidebarView.js';

export function SidebarViewMenu(): JSX.Element {
  const { open, toggle, close, triggerRef, menuRef } = useAnchoredMenu();

  const experimental = useExperimental('experimentalBatch');
  const { shown: batchShown } = useBatchView();
  const setMode = useBatchStore((s) => s.setMode);
  const attentionOnly = useUiStore((s) => s.attentionOnly);
  const setAttentionOnly = useUiStore((s) => s.setAttentionOnly);
  const stateFilter = useUiStore((s) => s.stateFilter);
  const setStateFilter = useUiStore((s) => s.setStateFilter);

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
        </div>
      ) : null}
    </div>
  );
}
