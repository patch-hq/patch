import { useExperimental } from '@patch/client';
import type { JSX } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useAnchoredMenu } from '../../lib/useAnchoredMenu.js';
import { CHAT_SORTS, effectiveGrouping } from '../../lib/chatGroups.js';
import { SIDEBAR_GROUPINGS } from '@patch/client';
import { useUiStore } from '../../stores/uiStore.js';

function Group<T extends string>({
  title,
  options,
  value,
  onPick,
  testid,
}: {
  title: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onPick: (v: T) => void;
  testid: string;
}): JSX.Element {
  return (
    <div role="group" aria-label={title} data-testid={testid}>
      <div className="sidebar-view-group-label">{title}</div>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="menuitemradio"
          aria-checked={opt.value === value}
          className={`menu-item sidebar-view-option${opt.value === value ? ' selected' : ''}`}
          data-testid={`${testid}-${opt.value}`}
          onClick={() => onPick(opt.value)}
        >
          <span className="sidebar-view-check">
            {opt.value === value ? <Check size={14} aria-hidden /> : null}
          </span>
          <span className="sidebar-view-option-label">{opt.label}</span>
        </button>
      ))}
    </div>
  );
}

/** How the list is grouped and ordered, as one menu hanging off a `Group · Sort` trigger. */
export function ListOptionsMenu(): JSX.Element {
  const { open, toggle, close, triggerRef, menuRef } = useAnchoredMenu();
  const tasksOn = useExperimental('experimentalTasks');
  const grouping = effectiveGrouping(
    useUiStore((s) => s.grouping),
    tasksOn,
  );
  const chatSort = useUiStore((s) => s.chatSort);
  const setGrouping = useUiStore((s) => s.setGrouping);
  const setChatSort = useUiStore((s) => s.setChatSort);
  const groupings = SIDEBAR_GROUPINGS.filter((o) => o.value !== 'tasks' || tasksOn);
  const label = (list: ReadonlyArray<{ value: string; label: string }>, v: string): string =>
    list.find((o) => o.value === v)?.label ?? v;
  return (
    <div className="sidebar-view-menu list-options-menu" data-testid="list-options-menu">
      <button
        type="button"
        ref={triggerRef}
        className="sidebar-view-trigger"
        data-testid="list-options-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
      >
        <span className="sidebar-view-trigger-label">
          {label(groupings, grouping)} · {label(CHAT_SORTS, chatSort)}
        </span>
        <ChevronDown size={14} aria-hidden className="sidebar-view-caret" />
      </button>
      {open ? (
        <div className="menu sidebar-view-popup" role="menu" ref={menuRef}>
          <Group
            title="Group by"
            options={groupings}
            value={grouping}
            onPick={(v) => {
              setGrouping(v);
              close();
            }}
            testid="sidebar-grouping"
          />
          <div className="menu-sep" />
          <Group
            title="Sort by"
            options={CHAT_SORTS}
            value={chatSort}
            onPick={(v) => {
              setChatSort(v);
              close();
            }}
            testid="sidebar-chat-sort"
          />
        </div>
      ) : null}
    </div>
  );
}
