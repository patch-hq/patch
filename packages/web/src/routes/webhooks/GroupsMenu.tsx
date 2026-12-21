import { useState, type JSX, type RefObject } from 'react';
import type { WebhookGroupView } from '@patch/wire/jobs';
import { Popover } from '../../components/Popover.js';
import { groupState } from './model.js';
import { TickBox } from './TickBox.js';

/**
 * The "Groups" menu of the ticked webhooks: a tick box per group, ticked when every ticked webhook
 * is in it and dashed when some are. Pressing one puts them all in, or takes them all out; New group
 * makes one holding them.
 */
export function GroupsMenu({
  anchorRef,
  groups,
  ticked,
  onSet,
  onCreate,
  onClose,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  groups: readonly WebhookGroupView[];
  ticked: readonly string[];
  /** Put the ticked webhooks into the group (`true`) or take them out. */
  onSet(group: WebhookGroupView, inside: boolean): void;
  onCreate(name: string): void;
  onClose(): void;
}): JSX.Element {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  return (
    <Popover
      anchorRef={anchorRef}
      onClose={onClose}
      align="end"
      role="menu"
      label="Groups"
      testId="wh-groups-menu"
      className="wh-gpick"
    >
      {groups.map((g) => {
        const state = groupState(g, ticked);
        return (
          <div className="wh-gpick-row" key={g.id}>
            <TickBox
              state={state}
              label={g.name}
              testId={`wh-gpick-${g.name}`}
              onToggle={() => onSet(g, state !== 'on')}
            />
            <span>{g.name}</span>
          </div>
        );
      })}
      <div className="menu-sep" />
      {naming ? (
        <form
          className="wh-gpick-new"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) onCreate(name.trim());
          }}
        >
          <input
            autoFocus
            value={name}
            placeholder="Group name"
            aria-label="Group name"
            data-testid="wh-gpick-name"
            onChange={(e) => setName(e.target.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={!name.trim()}>
            Create
          </button>
        </form>
      ) : (
        <button
          type="button"
          className="menu-item"
          data-testid="wh-gpick-new"
          onClick={() => setNaming(true)}
        >
          New group…
        </button>
      )}
    </Popover>
  );
}
