// ArtifactsPage (spec/14 § Artifacts — The library): every chat's artifacts, newest first, and the
// templates kept from them. Each opens on a click; its ⋯ menu manages it.
import { useEffect, useRef, useState, type JSX } from 'react';
import { Archive, Copy, LayoutTemplate, MessageSquare, Trash2 } from 'lucide-react';
import {
  api,
  relativeTime,
  saveAsTemplate,
  useArtifactList,
  useLinkDown,
  useTemplates,
  type LibraryArtifact,
} from '@patch/client';
import { count, errorCopy, type FailedVerb } from '@patch/wire';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { confirmDeleteTemplate, chatAboutTemplate } from '../lib/templates.js';
import { openRef } from '../lib/open.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { LibraryTile } from './LibraryTile.js';

function Problem({ error }: { error: string | null }): JSX.Element | null {
  const linkDown = useLinkDown();
  if (!linkDown && error === null) return null;
  return (
    <div className="route-error" data-testid="artifacts-error">
      {linkDown ? "Opens when you're back online" : error}
    </div>
  );
}

function Artifacts({ query, onSaved }: { query: string; onSaved(): void }): JSX.Element {
  const { artifacts, total, error, more, refresh } = useArtifactList({ q: query });
  const end = useRef<HTMLDivElement>(null);
  const next = useRef(more);
  next.current = more;
  const shown = artifacts?.length ?? 0;
  useEffect(() => {
    if (end.current === null) return;
    const seen = new IntersectionObserver((e) => {
      if (e.some((x) => x.isIntersecting)) next.current();
    });
    seen.observe(end.current);
    return () => seen.disconnect();
  }, [shown]);

  if (artifacts === undefined) return <Problem error={error} />;
  if (shown === 0) {
    return (
      <p className="jobs-no-matches" data-testid="artifacts-empty">
        {query.trim() ? 'No artifacts match.' : 'No artifacts yet'}
      </p>
    );
  }
  const failed = (what: FailedVerb) => (e: unknown) =>
    useUiStore.getState().pushError(errorCopy.failed(what), { detail: e as Error });
  const menu = (a: LibraryArtifact) => [
    {
      id: 'chat',
      label: 'Open chat',
      icon: <MessageSquare size={14} aria-hidden />,
      run: () => openRef({ kind: 'chat', chatId: a.chatId }),
    },
    {
      id: 'template',
      label: 'Save as template',
      icon: <Copy size={14} aria-hidden />,
      run: () => void saveAsTemplate(a).then(onSaved, failed('save')),
    },
    {
      id: 'archive',
      label: 'Archive',
      icon: <Archive size={14} aria-hidden />,
      run: () =>
        void api.archiveChatArtifacts(a.chatId, [a.artifactId]).then(refresh, failed('archive')),
    },
  ];
  return (
    <>
      <div className="pads-grid library-grid">
        {artifacts.map((a) => (
          <LibraryTile
            key={`${a.chatId}/${a.artifactId}`}
            testId={`artifact-tile-${a.artifactId}`}
            opens={{ kind: 'artifact', chatId: a.chatId, artifactId: a.artifactId }}
            name={a.title}
            thumbUrl={a.thumbUrl}
            about={deriveChatTitle(a.chatName)}
            when={relativeTime(a.updatedAt)}
            menu={menu(a)}
          />
        ))}
      </div>
      {shown < total ? <div ref={end} className="library-end" /> : null}
    </>
  );
}

function Templates({ query }: { query: string }): JSX.Element {
  const { templates, error } = useTemplates();
  if (templates === undefined) return <Problem error={error} />;
  const needle = query.trim().toLowerCase();
  const shown = templates.filter((t) => t.name.toLowerCase().includes(needle));
  if (shown.length === 0) {
    return (
      <p className="jobs-no-matches" data-testid="templates-empty">
        {needle ? 'No templates match.' : 'No templates yet'}
      </p>
    );
  }
  return (
    <div className="pads-grid library-grid">
      {shown.map((t) => (
        <LibraryTile
          key={t.templateId}
          testId={`template-tile-${t.templateId}`}
          opens={{ kind: 'template', templateId: t.templateId }}
          name={t.name}
          thumbUrl={t.thumbUrl}
          about={t.used === 0 ? 'Not used yet' : count(t.used, 'artifact')}
          menu={[
            {
              id: 'chat',
              label: 'Open in chat',
              icon: <MessageSquare size={14} aria-hidden />,
              run: () => void chatAboutTemplate(t),
            },
            {
              id: 'delete',
              label: 'Delete',
              icon: <Trash2 size={14} aria-hidden />,
              danger: true,
              run: () => void confirmDeleteTemplate(t),
            },
          ]}
        />
      ))}
    </div>
  );
}

export function ArtifactsPage({
  show,
  tabId,
}: {
  /** `templates`, or the artifacts. */
  show: string | undefined;
  tabId: string;
}): JSX.Element {
  const [query, setQuery] = useState('');
  const templates = show === 'templates';
  const go = (tab: 'templates' | undefined): void => {
    setQuery('');
    useLayoutStore
      .getState()
      .navigate(tabId, { kind: 'artifacts', ...(tab === undefined ? {} : { tab }) });
  };
  const what = templates ? 'Search templates' : 'Search artifacts';
  return (
    <main className="pads-route" data-testid="artifacts-route">
      <header className="route-head">
        <div className="fx-mode library-mode" role="radiogroup" aria-label="Show">
          <button
            type="button"
            role="radio"
            aria-checked={!templates}
            className={templates ? '' : 'on'}
            onClick={() => go(undefined)}
          >
            <LayoutTemplate size={14} aria-hidden /> Artifacts
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={templates}
            className={templates ? 'on' : ''}
            onClick={() => go('templates')}
          >
            <Copy size={14} aria-hidden /> Templates
          </button>
        </div>
        <input
          type="search"
          className="jobs-search"
          data-testid="artifacts-search"
          data-search-input
          placeholder={what}
          aria-label={what}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </header>
      {templates ? (
        <Templates query={query} />
      ) : (
        <Artifacts query={query} onSaved={() => go('templates')} />
      )}
    </main>
  );
}
