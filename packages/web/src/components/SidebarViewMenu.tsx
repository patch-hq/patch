// The sidebar's filter dropdown (spec/14 § Sidebar §1b): All, Unread, a state,
// or Batch. Picking one clears the other (`sidebarView` in @patch/client), so
// two filters can never stack.

import {
  applySidebarView,
  sidebarViewFrom,
  sidebarViewTriggerLabel,
  SIDEBAR_VIEW_OPTIONS,
  useBatchStore,
  useBatchView,
  useExperimental,
  useListViewStore,
  type SidebarView,
} from '@patch/client';
import type { JSX } from 'react';
import { ChevronDown } from 'lucide-react';
import { MenuButton } from './MenuButton.js';

export function SidebarViewMenu(): JSX.Element {
  const experimental = useExperimental('experimentalBatch');
  const { shown: batchShown } = useBatchView();
  const setMode = useBatchStore((s) => s.setMode);
  const filter = useListViewStore((s) => s.filter);
  const setList = useListViewStore((s) => s.set);

  const view = sidebarViewFrom(batchShown, filter);

  function choose(next: SidebarView, close: () => void): void {
    applySidebarView(next, {
      setBatchMode: (on) => setMode(on ? 'batch' : 'regular'),
      setFilter: (f) => setList({ filter: f }),
    });
    close();
  }

  return (
    <MenuButton
      testId="sidebar-view-menu"
      className="sidebar-view-menu"
      triggerProps={{
        className: `sidebar-view-trigger ${view !== 'all' ? 'active' : ''}`,
        'data-testid': 'sidebar-view-trigger',
      }}
      popup="listbox"
      popupClassName="sidebar-view-popup"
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
