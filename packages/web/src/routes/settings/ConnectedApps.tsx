// Settings → Connected apps (spec/01 § App items): the apps with a key of their
// own, connecting another, and removing one. A key is shown once.

import { useState, type JSX } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { relativeTime } from '@patch/client';
import { errorCopy, type ConnectedApp } from '@patch/wire';
import { api } from '../../api/rest.js';
import { useQueryView } from '../../lib/useQueryView.js';
import { Toggle } from '../../components/Toggle.js';
import { useUiStore } from '../../stores/uiStore.js';
import { CopyIcon } from '../webhooks/CopyIcon.js';
import { Group, LoadNote, Note, Row } from './ui.js';

const KEY = ['connected-apps'];

const lineOf = (a: ConnectedApp): string =>
  [
    `${a.items} ${a.items === 1 ? 'item' : 'items'}`,
    a.lastUsedAt === undefined ? 'Never used' : `Used ${relativeTime(a.lastUsedAt)}`,
    a.sendsAsUser === true ? 'Sends messages as you' : null,
    a.startsChats === true ? 'Starts chats' : null,
    a.updateError === undefined ? null : `Updates failing: ${a.updateError}`,
  ]
    .filter((x) => x !== null)
    .join(' · ');

export function ConnectedAppsGroup(): JSX.Element {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const query = useQuery({ queryKey: KEY, queryFn: () => api.listApps() });
  const read = useQueryView(query, KEY);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [updateUrl, setUpdateUrl] = useState('');
  const [sendsAsUser, setSendsAsUser] = useState(false);
  const [startsChats, setStartsChats] = useState(false);
  const [made, setMade] = useState<{ name: string; key: string } | null>(null);
  const refresh = (): void => void qc.invalidateQueries({ queryKey: KEY });

  const connect = useMutation({
    mutationFn: () =>
      api.connectApp({
        name: name.trim(),
        ...(updateUrl.trim() === '' ? {} : { updateUrl: updateUrl.trim() }),
        ...(sendsAsUser ? { sendsAsUser } : {}),
        ...(startsChats ? { startsChats } : {}),
      }),
    onSuccess: ({ app, key }) => {
      setMade({ name: app.name, key });
      setAdding(false);
      setName('');
      setUpdateUrl('');
      setSendsAsUser(false);
      setStartsChats(false);
      refresh();
    },
    onError: (e) => pushError(errorCopy.failed('save'), { detail: e as Error }),
  });
  const drop = useMutation({
    mutationFn: (id: string) => api.removeApp(id),
    onSuccess: refresh,
    onError: (e) => pushError(errorCopy.failed('save'), { detail: e as Error }),
  });
  const remove = async (a: ConnectedApp): Promise<void> => {
    const ok = await useUiStore.getState().confirm({
      title: `Remove ${a.name}`,
      message: `Remove ${a.name}? Its key stops working and its items are forgotten. The chats stay.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) drop.mutate(a.id);
  };

  const apps = query.data?.apps;
  return (
    <Group
      label="Apps"
      testid="connected-apps"
      after={
        adding ? null : (
          <div className="set-add-bar start">
            <button
              type="button"
              className="btn"
              data-testid="app-add"
              onClick={() => {
                setMade(null);
                setAdding(true);
              }}
            >
              Connect app
            </button>
          </div>
        )
      }
    >
      {apps === undefined ? (
        <LoadNote view={read.view} failed="Could not read connected apps" onRetry={read.retry} />
      ) : apps.length === 0 && !adding ? (
        <Note testid="apps-empty">No apps connected</Note>
      ) : null}
      {apps?.map((a) => (
        <Row key={a.id} testid={`app-${a.id}`} title={a.name} sub={lineOf(a)}>
          <button
            type="button"
            className="btn btn-ghost btn-danger"
            data-testid={`app-remove-${a.id}`}
            aria-label={`Remove ${a.name}`}
            onClick={() => void remove(a)}
          >
            Remove
          </button>
        </Row>
      ))}
      {made ? (
        <div className="set-row stack set-form" data-testid="app-key">
          <div className="set-field">
            <label className="set-row-title" htmlFor="app-key-value">
              Key for {made.name}
            </label>
            <div className="set-inline">
              <input id="app-key-value" className="set-grow" readOnly value={made.key} />
              <CopyIcon text={made.key} title="Copy key" />
            </div>
            <span className="set-sub">Copy it now: it is not shown again.</span>
          </div>
        </div>
      ) : null}
      {adding ? (
        <form
          className="set-row stack set-form"
          data-testid="app-form"
          onSubmit={(e) => {
            e.preventDefault();
            connect.mutate();
          }}
        >
          <label className="set-field">
            <span className="set-row-title">Name</span>
            <input
              type="text"
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="set-field">
            <span className="set-row-title">Update address (optional)</span>
            <input
              type="text"
              inputMode="url"
              placeholder="https://"
              value={updateUrl}
              onChange={(e) => setUpdateUrl(e.target.value)}
            />
          </label>
          <Row title="Can send messages as you">
            <Toggle
              checked={sendsAsUser}
              ariaLabel="Can send messages as you"
              testid="app-sends-as-user"
              onChange={setSendsAsUser}
            />
          </Row>
          <Row title="Can start chats on your computers">
            <Toggle
              checked={startsChats}
              ariaLabel="Can start chats on your computers"
              testid="app-starts-chats"
              onChange={setStartsChats}
            />
          </Row>
          <div className="set-inline">
            <button type="button" className="btn" onClick={() => setAdding(false)}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={name.trim() === '' || connect.isPending}
            >
              Connect
            </button>
          </div>
        </form>
      ) : null}
    </Group>
  );
}
