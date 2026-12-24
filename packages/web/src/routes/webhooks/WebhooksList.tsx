// Jobs → Webhooks: every webhook as a row with the groups it is in, group chips to narrow the
// list, tick boxes and a Groups menu to set several webhooks' groups at once, and the way into
// Chat access and a new webhook (spec/14 § Jobs view — Webhooks).

import { useMemo, useRef, useState, type JSX } from 'react';
import { ChevronRight, Plus } from 'lucide-react';
import { combineViews } from '@patch/client';
import { api } from '../../api/rest.js';
import { LoadState } from '../../components/LoadState.js';
import { openRef } from '../../lib/open.js';
import { useWebhooksView } from '../../stores/webhooksViewStore.js';
import { EditGroups } from './EditGroups.js';
import { GroupsMenu } from './GroupsMenu.js';
import { useAddressList, useGroupList, useWebhookWrite } from './hooks.js';
import { senderLabel } from './model.js';
import { JobsSeg } from './JobsSeg.js';
import { TickBox } from './TickBox.js';
import { Tag } from '../../components/Tag.js';

export function WebhooksList(): JSX.Element {
  const addressList = useAddressList();
  const groupList = useGroupList();
  const { addresses, loaded } = addressList;
  const { groups } = groupList;
  const view = combineViews(addressList.view, groupList.view);
  const group = useWebhooksView((s) => s.group);
  const setGroup = useWebhooksView((s) => s.setGroup);
  const [ticked, setTicked] = useState<string[]>([]);
  const [menu, setMenu] = useState(false);
  const groupsButton = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);

  const names = useMemo(() => new Map(groups.map((g) => [g.id, g.name])), [groups]);
  const current = groups.find((g) => g.id === group);
  const rows = useMemo(
    () => addresses.filter((a) => current === undefined || (a.groups ?? []).includes(current.id)),
    [addresses, current],
  );

  const setMembers = useWebhookWrite('update', ({ id, inside }: { id: string; inside: boolean }) =>
    inside ? api.addToWebhookGroup(id, ticked) : api.removeFromWebhookGroup(id, ticked),
  );
  const makeGroup = useWebhookWrite(
    'create',
    (name: string) => api.createWebhookGroup(name, ticked),
    () => {
      setMenu(false);
      setNaming(null);
    },
  );

  if (!loaded || !groupList.loaded) {
    return (
      <main className="jl-page wh-page" data-testid="webhooks-route">
        <LoadState
          view={view}
          failed={{
            text: `Failed to load webhooks: ${(addressList.error ?? groupList.error)?.message}`,
          }}
          onRetry={() => {
            addressList.retry();
            groupList.retry();
          }}
        />
      </main>
    );
  }

  const toggle = (id: string): void =>
    setTicked((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id]));

  return (
    <main className="jl-page wh-page" data-testid="webhooks-route">
      <header className="wh-head">
        <JobsSeg />
        <span className="wh-sp" />
        <button
          type="button"
          className="btn btn-lg"
          data-testid="wh-chat-access"
          onClick={() => openRef({ kind: 'webhookAccess' }, 'add')}
        >
          Chat access
        </button>
        <button
          type="button"
          className="btn btn-primary btn-lg"
          data-testid="wh-new"
          onClick={() => openRef({ kind: 'webhook', addressId: 'new' }, 'add')}
        >
          <Plus size={16} aria-hidden />
          <span className="wh-new-label">New webhook</span>
        </button>
      </header>

      <div className="wh-chips" data-testid="wh-group-chips">
        <button
          type="button"
          className={`chip${group === null ? ' selected' : ''}`}
          onClick={() => setGroup(null)}
        >
          All
        </button>
        {groups.map((g) => (
          <button
            key={g.id}
            type="button"
            className={`chip${group === g.id ? ' selected' : ''}`}
            data-testid={`wh-chip-${g.name}`}
            onClick={() => setGroup(g.id)}
          >
            {g.name}
          </button>
        ))}
        {naming === null ? (
          <button
            type="button"
            className="chip wh-chip-new"
            data-testid="wh-new-group"
            onClick={() => setNaming('')}
          >
            + New group
          </button>
        ) : (
          <form
            className="wh-chip-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (naming.trim()) makeGroup.mutate(naming.trim());
            }}
          >
            <input
              autoFocus
              value={naming}
              placeholder="Group name"
              aria-label="New group name"
              data-testid="wh-new-group-name"
              onChange={(e) => setNaming(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setNaming(null);
              }}
            />
          </form>
        )}
        <button
          type="button"
          className="btn btn-ghost wh-edit-link"
          data-testid="wh-edit-groups-open"
          aria-expanded={editing}
          onClick={() => setEditing((e) => !e)}
        >
          Edit groups
        </button>
      </div>

      {editing ? (
        <EditGroups
          key={groups.map((g) => g.id + g.name).join()}
          groups={groups}
          onDone={() => setEditing(false)}
        />
      ) : null}

      {current ? (
        <div className="wh-greq">
          <button
            type="button"
            className="link-btn"
            data-testid="wh-group-requests"
            onClick={() => openRef({ kind: 'webhookGroup', groupId: current.id }, 'add')}
          >
            Requests from {current.name} ›
          </button>
        </div>
      ) : null}

      {ticked.length > 0 ? (
        <div className="wh-selbar" data-testid="wh-selbar">
          <span>{ticked.length} selected</span>
          <span className="wh-sp" />
          <div className="wh-rel">
            <button
              ref={groupsButton}
              type="button"
              className="btn"
              aria-haspopup="menu"
              aria-expanded={menu}
              data-testid="wh-groups-button"
              onClick={() => setMenu((m) => !m)}
            >
              Groups ▾
            </button>
            {menu ? (
              <GroupsMenu
                anchorRef={groupsButton}
                groups={groups}
                ticked={ticked}
                onSet={(g, inside) => setMembers.mutate({ id: g.id, inside })}
                onCreate={(name) => makeGroup.mutate(name)}
                onClose={() => setMenu(false)}
              />
            ) : null}
          </div>
          <button type="button" className="btn" onClick={() => setTicked([])}>
            Clear
          </button>
        </div>
      ) : null}

      {rows.length === 0 ? (
        <p className="jl-empty" data-testid="wh-empty">
          {addresses.length === 0 ? 'No webhooks' : 'No webhooks in this group'}
        </p>
      ) : null}
      {rows.length > 0 ? (
        <ul className="jl wh-list" data-testid="wh-list">
          {rows.map((a) => (
            <li
              key={a.id}
              className={`wh-row${ticked.includes(a.id) ? ' on' : ''}`}
              data-testid={`wh-row-${a.name}`}
              onClick={() => openRef({ kind: 'webhook', addressId: a.id }, 'add')}
            >
              <TickBox
                state={ticked.includes(a.id) ? 'on' : 'off'}
                label={`Select ${a.name}`}
                testId={`wh-tick-${a.name}`}
                onToggle={() => toggle(a.id)}
              />
              <button
                type="button"
                className="wh-name"
                onClick={(e) => {
                  e.stopPropagation();
                  openRef({ kind: 'webhook', addressId: a.id }, 'add');
                }}
              >
                {a.name}
              </button>
              <span className="wh-gchips">
                {(a.groups ?? []).map((id) => (
                  <Tag key={id}>{names.get(id) ?? id}</Tag>
                ))}
              </span>
              <span className="wh-preset">{senderLabel(a)}</span>
              <ChevronRight size={16} className="wh-go" aria-hidden />
            </li>
          ))}
        </ul>
      ) : null}
    </main>
  );
}
