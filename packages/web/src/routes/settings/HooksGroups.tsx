// Settings → Hooks (spec/14 § `/settings` details — Hooks, spec/20-hooks.md).
// List every configured hook, with an editor for add/edit, same shape as
// Settings → Keys' Secrets block: a card of rows, an inline editor form,
// enable/disable, delete.

import { useProjects } from '../../lib/projects.js';
import type { JSX } from 'react';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Hook, HookKind } from '@patch/wire/hooks';
import { isJunkFolder, isReservedSpecialThread, errorCopy } from '@patch/wire';
import { api, ApiError } from '../../api/rest.js';
import { useUiStore } from '../../stores/uiStore.js';
import { Toggle } from '../../components/Toggle.js';
import {
  defaultHostId,
  hostNameOf,
  useChatList,
  usePresenceStore,
  useHostModels,
  useLoadView,
  blankHookDraft,
  draftFromHook,
  draftToBody,
  type HookDraft,
} from '@patch/client';
import { Group, LoadNote, Note, Row } from './ui.js';
import { useQueryView } from '../../lib/useQueryView.js';

function problemText(err: unknown): string {
  if (err instanceof ApiError && err.body && typeof err.body === 'object') {
    const message = (err.body as { message?: unknown }).message;
    if (typeof message === 'string' && message !== '') return message;
  }
  return err instanceof Error ? err.message : String(err);
}

export function HooksGroups(): JSX.Element {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const hooksQuery = useQuery({ queryKey: ['hooks'], queryFn: () => api.listHooks() });
  const { data, error } = hooksQuery;
  const read = useQueryView(hooksQuery);
  const [editing, setEditing] = useState<HookDraft | null>(null);

  const invalidate = (): Promise<void> => qc.invalidateQueries({ queryKey: ['hooks'] });

  const saveMut = useMutation({
    mutationFn: (d: HookDraft) =>
      d.id ? api.patchHook(d.id, draftToBody(d)) : api.createHook(draftToBody(d)),
    onSuccess: () => {
      setEditing(null);
      void invalidate();
    },
    onError: (e) => pushError(errorCopy.failed('save'), { detail: problemText(e) }),
  });
  const deleteMut = useMutation({
    mutationFn: (id: string) => api.deleteHook(id),
    onSuccess: () => void invalidate(),
    onError: (e) => pushError(errorCopy.failed('save'), { detail: problemText(e) }),
  });
  const toggleMut = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      enabled ? api.enableHook(id) : api.disableHook(id),
    onSuccess: () => void invalidate(),
    onError: (e) => pushError(errorCopy.failed('save'), { detail: problemText(e) }),
  });

  async function remove(h: Hook): Promise<void> {
    const ok = await useUiStore.getState().confirm({
      title: `Delete ${h.name}`,
      message: `Delete the hook "${h.name}"? It stops checking messages immediately.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok) deleteMut.mutate(h.id);
  }

  const busy = saveMut.isPending;
  const hooks = data?.hooks ?? [];

  return (
    <>
      <Group
        label="Message hooks"
        testid="hooks-messages"
        after={
          editing ? null : (
            <div className="set-add-bar start">
              <button
                type="button"
                className="btn"
                data-testid="hook-add"
                onClick={() => setEditing(blankHookDraft())}
              >
                Add hook
              </button>
            </div>
          )
        }
      >
        {!data ? (
          <LoadNote
            view={read.view}
            testid={read.view === 'failed' ? 'hooks-error' : undefined}
            failed={`Could not read hooks: ${problemText(error)}`}
            onRetry={read.retry}
          />
        ) : hooks.length === 0 && !editing ? (
          <Note testid="hooks-empty">No hooks configured</Note>
        ) : null}
        {hooks.map((h) =>
          editing && editing.id === h.id ? (
            <HookEditor
              key={h.id}
              draft={editing}
              busy={busy}
              onChange={setEditing}
              onCancel={() => setEditing(null)}
              onSave={() => saveMut.mutate(editing)}
            />
          ) : (
            <Row key={h.id} title={h.name} sub={`${h.when} · ${h.kind}`} testid={`hook-${h.id}`}>
              <Toggle
                checked={h.enabled}
                testid={`hook-${h.id}-enabled`}
                onChange={(next) => toggleMut.mutate({ id: h.id, enabled: next })}
              />
              <button
                type="button"
                className="btn"
                data-testid={`hook-${h.id}-edit`}
                onClick={() => setEditing(draftFromHook(h))}
              >
                Edit
              </button>
            </Row>
          ),
        )}
        {editing && editing.id === null ? (
          <HookEditor
            draft={editing}
            busy={busy}
            onChange={setEditing}
            onCancel={() => setEditing(null)}
            onSave={() => saveMut.mutate(editing)}
          />
        ) : null}
        {editing?.id ? (
          <div className="set-row" data-testid={`hook-${editing.id}-delete-row`}>
            <button
              type="button"
              className="btn btn-ghost btn-danger"
              data-testid={`hook-${editing.id}-delete`}
              onClick={() => {
                const h = hooks.find((x) => x.id === editing.id);
                if (h) void remove(h);
              }}
            >
              Delete
            </button>
          </div>
        ) : null}
      </Group>
    </>
  );
}

/** What the Model row says until the host's models are here: the link, loading, slow, or why they could not be read. */
export function ModelsNote({
  catalog,
}: {
  catalog: ReturnType<typeof useHostModels>;
}): JSX.Element | null {
  const view = useLoadView({
    hasValue: catalog.status === 'ready',
    pending: catalog.status === 'loading' || catalog.status === 'idle',
    error: catalog.status === 'error' ? (catalog.error ?? 'unknown error') : null,
  });
  return (
    <LoadNote
      view={view}
      failed={`Couldn’t load models: ${catalog.error ?? 'unknown error'}`}
      onRetry={catalog.reload}
      testid="hook-editor-model-error"
    />
  );
}

function HookEditor({
  draft,
  busy,
  onChange,
  onCancel,
  onSave,
}: {
  draft: HookDraft;
  busy: boolean;
  onChange(d: HookDraft): void;
  onCancel(): void;
  onSave(): void;
}): JSX.Element {
  const hosts = usePresenceStore((st) => st.hosts);
  const chats = useChatList();
  const folderData = useProjects();
  // The first host the hook is gated to, else the account default. No host means no list — said, not guessed.
  const modelHostId = draft.hosts[0] ?? defaultHostId(hosts);
  const modelCatalog = useHostModels(draft.kind === 'prompt' ? modelHostId : null);

  const hostOptions = Object.values(hosts).flatMap((h) => {
    const label = hostNameOf(h);
    return label === null ? [] : [{ value: h.hostId, label }];
  });
  const folderOptions = [
    ...new Set([
      ...(folderData?.hosts ?? []).flatMap((h) => [
        ...h.roots,
        ...h.recent.filter((f) => !isJunkFolder(f)),
      ]),
      ...chats
        .filter((c) => !isReservedSpecialThread(c.chatId) && !isJunkFolder(c.folder))
        .map((c) => c.folder),
    ]),
  ]
    .filter((f) => f !== '')
    .sort()
    .map((f) => ({ value: f, label: f }));
  const chatOptions = chats.map((c) => ({
    value: c.chatId,
    label: c.name ?? c.folder ?? c.chatId,
  }));
  const modelOptions = modelCatalog.models.map((m) => ({ value: m.id, label: m.label }));
  if (draft.model !== '' && !modelOptions.some((m) => m.value === draft.model)) {
    modelOptions.unshift({ value: draft.model, label: draft.model });
  }

  const canSave =
    draft.name.trim() !== '' &&
    (draft.kind === 'script'
      ? draft.command.trim() !== ''
      : draft.instructions.trim() !== '' && draft.model.trim() !== '');
  return (
    <form
      className="set-row stack set-form"
      data-testid="hook-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave) onSave();
      }}
    >
      <label className="set-field">
        <span className="set-row-title">Name</span>
        <input
          value={draft.name}
          data-testid="hook-editor-name"
          autoFocus
          onChange={(e) => onChange({ ...draft, name: e.target.value })}
        />
      </label>
      <label className="set-field">
        <span className="set-row-title">Kind</span>
        <select
          value={draft.kind}
          data-testid="hook-editor-kind"
          onChange={(e) => onChange({ ...draft, kind: e.target.value as HookKind })}
        >
          <option value="script">script</option>
          <option value="prompt">prompt</option>
        </select>
      </label>
      {draft.kind === 'script' ? (
        <label className="set-field">
          <span className="set-row-title">Command</span>
          <textarea
            className="mono"
            value={draft.command}
            data-testid="hook-editor-command"
            onChange={(e) => onChange({ ...draft, command: e.target.value })}
          />
        </label>
      ) : (
        <>
          <label className="set-field">
            <span className="set-row-title">Instructions</span>
            <textarea
              value={draft.instructions}
              data-testid="hook-editor-instructions"
              onChange={(e) => onChange({ ...draft, instructions: e.target.value })}
            />
          </label>
          <label className="set-field">
            <span className="set-row-title">Model</span>
            <select
              value={draft.model}
              data-testid="hook-editor-model"
              onChange={(e) => onChange({ ...draft, model: e.target.value })}
            >
              <option value="">Select a model…</option>
              {modelOptions.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
            {modelHostId === null ? (
              <Note testid="hook-editor-model-error">
                No host to read models from — gate the hook to a host first.
              </Note>
            ) : (
              <ModelsNote catalog={modelCatalog} />
            )}
          </label>
        </>
      )}
      <label className="set-field">
        <span className="set-row-title">Hosts (none selected = any)</span>
        <MultiSelect
          values={draft.hosts}
          options={hostOptions}
          testid="hook-editor-hosts"
          onChange={(v) => onChange({ ...draft, hosts: v })}
        />
      </label>
      <label className="set-field">
        <span className="set-row-title">Folders (none selected = any)</span>
        <MultiSelect
          values={draft.folders}
          options={folderOptions}
          testid="hook-editor-folders"
          onChange={(v) => onChange({ ...draft, folders: v })}
        />
      </label>
      <label className="set-field">
        <span className="set-row-title">Chats (none selected = any)</span>
        <MultiSelect
          values={draft.chatIds}
          options={chatOptions}
          testid="hook-editor-chatids"
          onChange={(v) => onChange({ ...draft, chatIds: v })}
        />
      </label>
      <Row title="Special threads only">
        <Toggle
          checked={draft.specialThreads}
          testid="hook-editor-special-threads"
          onChange={(next) => onChange({ ...draft, specialThreads: next })}
        />
      </Row>
      <label className="set-field">
        <span className="set-row-title">Filter (JSONata, optional)</span>
        <input
          className="mono"
          value={draft.filter}
          data-testid="hook-editor-filter"
          onChange={(e) => onChange({ ...draft, filter: e.target.value })}
        />
      </label>
      <label className="set-field">
        <span className="set-row-title">Timeout (ms)</span>
        <input
          type="number"
          value={draft.timeoutMs}
          data-testid="hook-editor-timeout"
          placeholder="15000"
          onChange={(e) => onChange({ ...draft, timeoutMs: e.target.value })}
        />
      </label>
      <Row title="Enabled">
        <Toggle
          checked={draft.enabled}
          testid="hook-editor-enabled"
          onChange={(next) => onChange({ ...draft, enabled: next })}
        />
      </Row>
      <div className="set-actions">
        <span className="set-spacer" />
        <button
          type="button"
          className="btn btn-ghost"
          data-testid="hook-editor-cancel"
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="btn btn-primary"
          data-testid="hook-editor-save"
          disabled={busy || !canSave}
        >
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );
}

/** A dropdown that takes several values; a saved value no longer offered stays listed. */
function MultiSelect({
  values,
  options,
  testid,
  onChange,
}: {
  values: string[];
  options: Array<{ value: string; label: string }>;
  testid: string;
  onChange(v: string[]): void;
}): JSX.Element {
  const all = [
    ...values
      .filter((v) => !options.some((o) => o.value === v))
      .map((v) => ({ value: v, label: v })),
    ...options,
  ];
  return (
    <select
      multiple
      value={values}
      data-testid={testid}
      onChange={(e) => onChange(Array.from(e.target.selectedOptions, (o) => o.value))}
    >
      {all.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
