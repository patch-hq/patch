// Settings → Memories: what Claude Code remembers between chats, one list for
// the whole account (spec/02 § Memories). A memory written on any host is here,
// and an edit or a delete here reaches every host.
//
// The list lives on the server and is read a page at a time, so a thousand
// memories cost one page on screen. A memory's text is read when it is opened.
// Nothing is patched locally: a change goes to the server, and the list is read
// again when the server says memories changed.

import { formatDay } from '../../lib/formatDateTime.js';
import type { JSX } from 'react';
import { useDeferredValue, useEffect, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { ACCOUNT_MEMORY_SCOPE, errorCopy, type MemorySummary } from '@patch/wire';
import { api } from '../../api/rest.js';
import { MEMORIES_CHANGED_EVENT } from '../../connection/accountEvents.js';
import { useUiStore } from '../../stores/uiStore.js';
import { Toggle } from '../../components/Toggle.js';
import { Markdown } from '../../components/Markdown.js';
import { isSubmitChord } from '../../lib/submitChord.js';
import { patchShared, problemText } from './sharedWrite.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { Group, Note, Row, SettingsPage } from './ui.js';

const TYPES = ['user', 'feedback', 'project', 'reference'] as const;
type Filter = 'All' | (typeof TYPES)[number];
const ALL_PROJECTS = '';

/** A memory's project as a person names it: the repository or folder, or "About you" for the account's own. */
export function scopeLabel(scope: string): string {
  return scope === ACCOUNT_MEMORY_SCOPE ? 'About you' : (scope.split('/').at(-1) ?? scope);
}

export function MemoriesPage(): JSX.Element {
  const enabled = usePreferencesStore((s) => s.preferences.harnessMemoryEnabled);
  const loaded = usePreferencesStore((s) => s.loaded);
  return (
    <SettingsPage
      intro="What Claude Code remembers between chats, on every host."
      title="Memories"
      testid="settings-memories"
      fill
    >
      <Group>
        <Row title="Remember between chats">
          <Toggle
            checked={enabled}
            disabled={!loaded}
            onChange={(next) => void patchShared('memory', { harnessMemoryEnabled: next })}
            testid="harness-memory-enabled"
          />
        </Row>
      </Group>
      <MemoryBrowser />
    </SettingsPage>
  );
}

function MemoryBrowser(): JSX.Element {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('All');
  const [scope, setScope] = useState(ALL_PROJECTS);
  const [selected, setSelected] = useState<string | null>(null);
  const q = useDeferredValue(query.trim());
  const client = useQueryClient();

  useEffect(() => {
    const reload = (): void => void client.invalidateQueries({ queryKey: ['memories'] });
    window.addEventListener(MEMORIES_CHANGED_EVENT, reload);
    return () => window.removeEventListener(MEMORIES_CHANGED_EVENT, reload);
  }, [client]);

  const list = useInfiniteQuery({
    queryKey: ['memories', 'list', q, filter, scope],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api.memories({
        q,
        type: filter === 'All' ? undefined : filter,
        scope: scope === ALL_PROJECTS ? undefined : scope,
        offset: pageParam,
      }),
    getNextPageParam: (last, pages) => {
      const read = pages.reduce((n, p) => n + p.entries.length, 0);
      return read < last.total ? read : undefined;
    },
  });

  const pages = list.data?.pages ?? [];
  const entries = pages.flatMap((p) => p.entries);
  const total = pages[0]?.total ?? 0;
  const scopes = pages[0]?.scopes ?? [];
  const current = entries.find((m) => m.id === selected) ?? entries[0] ?? null;
  const groups = new Map<string, MemorySummary[]>();
  for (const m of entries) groups.set(m.scope, [...(groups.get(m.scope) ?? []), m]);

  if (list.error) {
    return (
      <Group>
        <Note testid="memory-error">Could not read the memories: {problemText(list.error)}</Note>
      </Group>
    );
  }
  return (
    <>
      <div className="set-mem-filter">
        <input
          type="search"
          aria-label="Search memories"
          data-testid="memory-search"
          placeholder="Search memories"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label="Project"
          data-testid="memory-project"
          value={scope}
          onChange={(e) => setScope(e.target.value)}
        >
          <option value={ALL_PROJECTS}>All projects</option>
          {scopes.map((s) => (
            <option key={s.scope} value={s.scope}>
              {scopeLabel(s.scope)} ({s.count})
            </option>
          ))}
        </select>
        <div className="set-pills" role="group" aria-label="Memory type">
          {(['All', ...TYPES] as Filter[]).map((t) => (
            <button
              key={t}
              type="button"
              className={t === filter ? 'on' : undefined}
              aria-pressed={t === filter}
              data-testid={`memory-filter-${t}`}
              onClick={() => setFilter(t)}
            >
              {t}
            </button>
          ))}
        </div>
      </div>
      {list.isPending ? null : total === 0 ? (
        <Group>
          <Note testid="memory-empty">
            {q === '' && filter === 'All' && scope === ALL_PROJECTS
              ? 'No memories yet'
              : 'No matches'}
          </Note>
        </Group>
      ) : (
        <div className="set-mem" data-testid="memory-list">
          <div className="set-mem-list">
            {[...groups.entries()].map(([groupScope, ms]) => (
              <div key={groupScope} className="set-mem-project">
                <div className="set-mem-proj">
                  <span className="set-label">{scopeLabel(groupScope)}</span>
                  <span className="set-chip">{ms.length}</span>
                </div>
                {ms.map((m) => (
                  <button
                    type="button"
                    key={m.id}
                    className={`set-mem-item${current?.id === m.id ? ' on' : ''}`}
                    data-testid={`memory-${m.id}`}
                    onClick={() => setSelected(m.id)}
                  >
                    <b>{m.name || m.file}</b>
                    {m.description ? <small>{m.description}</small> : null}
                  </button>
                ))}
              </div>
            ))}
            {list.hasNextPage ? (
              <button
                type="button"
                className="btn"
                data-testid="memory-more"
                disabled={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                Show more ({total - entries.length} left)
              </button>
            ) : null}
          </div>
          {current ? (
            <MemoryDetail key={`${current.id}@${current.updatedAt}`} memory={current} />
          ) : null}
        </div>
      )}
    </>
  );
}

function MemoryDetail({ memory }: { memory: MemorySummary }): JSX.Element {
  const client = useQueryClient();
  const detail = useQuery({
    queryKey: ['memories', 'one', memory.id, memory.updatedAt],
    queryFn: () => api.memory(memory.id),
  });
  const [draft, setDraft] = useState<string | null>(null);
  const body = detail.data?.body;
  const meta = [
    memory.memoryType || 'unknown',
    scopeLabel(memory.scope),
    formatDay(memory.updatedAt),
  ];

  async function save(): Promise<void> {
    const next = draft;
    setDraft(null);
    if (next === null || next === body) return;
    try {
      await api.editMemory(memory.id, next);
      void client.invalidateQueries({ queryKey: ['memories'] });
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.failed('save'), { detail: problemText(e) });
    }
  }

  async function remove(): Promise<void> {
    const ok = await useUiStore.getState().confirm({
      title: 'Delete memory',
      message: `Delete “${memory.name || memory.file}” from every host?`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteMemory(memory.id);
      void client.invalidateQueries({ queryKey: ['memories'] });
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.failed('delete'), { detail: problemText(e) });
    }
  }

  return (
    <div className="set-mem-detail" data-testid="memory-detail">
      <h3 className="display">{memory.name || memory.file}</h3>
      <div className="set-sub" data-testid="memory-meta">
        {meta.join(' · ')}
      </div>
      {body === undefined ? (
        <p className="set-sub">{detail.error ? problemText(detail.error) : 'Reading…'}</p>
      ) : draft !== null ? (
        <textarea
          className="set-mem-body"
          aria-label="Memory text"
          data-testid="memory-body"
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={(e) => {
            if (!isSubmitChord(e)) return;
            e.preventDefault();
            void save();
          }}
        />
      ) : (
        <div className="set-mem-body set-mem-md" data-testid="memory-rendered">
          <Markdown content={body} />
        </div>
      )}
      <div className="set-actions start">
        {body !== undefined && draft === null ? (
          <button
            type="button"
            className="btn"
            data-testid="memory-edit"
            onClick={() => setDraft(body)}
          >
            Edit
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-ghost btn-danger"
          data-testid={`memory-${memory.id}-remove`}
          onClick={() => void remove()}
        >
          Delete
        </button>
      </div>
    </div>
  );
}
