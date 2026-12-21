// The sidebar's filter dropdown (spec/14 § Sidebar §1b): All, Unread, a state,
// or Batch. Each option sets exactly one of the three underlying pieces of state
// (`sidebarView` in @patch/client), so two filters can never stack.

import {
  applySidebarView,
  sidebarViewFrom,
  sidebarViewTriggerLabel,
  SIDEBAR_VIEW_OPTIONS,
  useBatchStore,
  useBatchView,
  useExperimental,
  type SidebarView,
} from '@patch/client';
import type { JSX } from 'react';
import { ChevronDown } from 'lucide-react';
import { useUiStore } from '../stores/uiStore.js';
import { MenuButton } from './MenuButton.js';

export function SidebarViewMenu(): JSX.Element {
  const experimental = useExperimental('experimentalBatch');
  const { shown: batchShown } = useBatchView();
  const setMode = useBatchStore((s) => s.setMode);
  const attentionOnly = useUiStore((s) => s.attentionOnly);
  const setAttentionOnly = useUiStore((s) => s.setAttentionOnly);
  const stateFilter = useUiStore((s) => s.stateFilter);
  const setStateFilter = useUiStore((s) => s.setStateFilter);

  const view = sidebarViewFrom(batchShown, attentionOnly, stateFilter);

  function choose(next: SidebarView, close: () => void): void {
    applySidebarView(next, {
      setBatchMode: (on) => setMode(on ? 'batch' : 'regular'),
      setAttentionOnly,
      setStateFilter,
    });
    close();
  }

  return (
    <MenuButton
      testId="sidebar-view-menu"
      className="sidebar-view-menu"
      triggerClassName={`sidebar-view-trigger ${view !== 'all' ? 'active' : ''}`}
      triggerTestId="sidebar-view-trigger"
      popup="listbox"
      popupClassName="menu sidebar-view-popup"
      popupTestId="sidebar-view-popup"
      popupLabel="Sidebar view"
      trigger={
        <>
          <span className="sidebar-view-trigger-label">{sidebarViewTriggerLabel(view)}</span>
          <ChevronDown size={14} aria-hidden className="sidebar-view-caret" />
        </>
      }
    >
      {(close) =>
        SIDEBAR_VIEW_OPTIONS.filter((opt) => experimental || opt.value !== 'batch').map((opt) => (
          <button
            key={opt.value}
            type="button"
            role="option"
            aria-selected={opt.value === view}
            className={`menu-item sidebar-view-option ${opt.value === view ? 'selected' : ''}`}
            data-testid={`sidebar-view-option-${opt.value}`}
            onClick={() => choose(opt.value, close)}
          >
            <span className="sidebar-view-option-label">{opt.label}</span>
            {opt.value === view ? (
              <span className="sidebar-view-option-check" aria-hidden>
                ✓
              </span>
            ) : null}
          </button>
        ))
      }
    </MenuButton>
  );
}
