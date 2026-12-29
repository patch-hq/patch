// The Artifacts page's lists and what it does to them, for the web and the phone
// (spec/14 § Artifacts — The library).
import { useCallback, useEffect, useRef, useState } from 'react';
import { artifactsCopy, templatesCopy } from '../copy/copies.js';
import { useLoad, useRetryView, type LoadView } from '../copy/loadView.js';
import { submitChange } from '../changes/submit.js';
import { api, type ArtifactTemplate, type LibraryArtifact } from '../rest/index.js';
import { useLink } from './link.js';

const PAGE = 60;
const POLL_MS = 10_000;
/** Typing settles before the server is asked. */
const TYPING_MS = 200;

export interface ArtifactList {
  /** Undefined until something has been answered on this device. */
  artifacts: LibraryArtifact[] | undefined;
  total: number;
  error: string | null;
  /** What to draw while there is nothing to show. */
  view: LoadView;
  /** Asks for the next page, when there is one. */
  more(): void;
  refresh(): Promise<void>;
  /** Ask again in place of an ask still out. */
  retry(): void;
}

/** Every chat's artifacts, newest first: those matching `q`, or those made from `templateId`. */
export function useArtifactList({
  q = '',
  templateId,
}: { q?: string; templateId?: string } = {}): ArtifactList {
  const link = useLink();
  const ask = JSON.stringify([q.trim(), templateId ?? null]);
  const whole = q.trim() === '' && templateId === undefined;
  const kept = artifactsCopy().use((c) => c.value);
  const [answer, setAnswer] = useState<{
    ask: string;
    total: number;
    artifacts: LibraryArtifact[];
  }>();
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState({ ask, limit: PAGE });
  const limit = page.ask === ask ? page.limit : PAGE;
  const latest = useRef(0);
  /** The ask that is out, so a tick of the poll joins it: a slow answer is never dropped for a newer ask. */
  const out = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    out.current = `${ask}\n${limit}`;
    try {
      const got = await api.listArtifacts({ q: q.trim(), templateId, limit });
      if (mine !== latest.current) return;
      setAnswer({ ask, ...got });
      setError(null);
      if (whole && limit === PAGE) artifactsCopy().set(got);
    } catch (e) {
      if (mine === latest.current) setError((e as Error).message);
    } finally {
      if (mine === latest.current) out.current = null;
    }
  }, [ask, limit, q, templateId, whole]);

  useEffect(() => {
    if (link !== 'up') return;
    const first = setTimeout(() => void refresh(), whole || templateId ? 0 : TYPING_MS);
    const poll = setInterval(() => {
      if (out.current !== `${ask}\n${limit}`) void refresh();
    }, POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(poll);
    };
  }, [ask, limit, link, refresh, whole, templateId]);

  const shown = answer?.ask === ask ? answer : whole ? kept : undefined;
  // While the server is asked about a new search, what is held is searched here.
  const held = templateId === undefined ? (answer ?? kept)?.artifacts : undefined;
  const needle = q.trim().toLowerCase();
  const artifacts = shown?.artifacts ?? held?.filter((a) => a.title.toLowerCase().includes(needle));
  const total = shown?.total ?? 0;
  const { view, retry } = useRetryView(
    { hasValue: artifacts !== undefined, pending: error === null, error },
    () => {
      setError(null);
      void refresh();
    },
  );
  return {
    artifacts,
    total,
    error,
    view,
    more: () => {
      // Not while the last one asked for is still on its way.
      if (shown && shown.total > shown.artifacts.length && shown.artifacts.length >= limit)
        setPage({ ask, limit: limit + PAGE });
    },
    refresh,
    retry,
  };
}

export interface TemplateList {
  templates: ArtifactTemplate[] | undefined;
  error: string | null;
  view: LoadView;
  retry(): Promise<void>;
}

export function useTemplates(): TemplateList {
  const link = useLink();
  const copy = templatesCopy();
  const { value, error, view, retry } = useLoad(copy);
  useEffect(() => {
    if (link !== 'up') return;
    void copy.refresh();
    const poll = setInterval(() => void copy.refresh(), POLL_MS);
    return () => clearInterval(poll);
  }, [link, copy]);
  return { templates: value?.templates, error, view, retry };
}

export async function saveAsTemplate(a: LibraryArtifact): Promise<string> {
  const { templateId } = await api.saveArtifactTemplate(a.chatId, a.artifactId);
  await templatesCopy().refresh();
  return templateId;
}

export async function deleteTemplate(templateId: string): Promise<void> {
  await api.deleteArtifactTemplate(templateId);
  await templatesCopy().refresh();
}

/** What the confirmation says of the artifacts a deleted template leaves. */
export const templateDeleteLine = (t: ArtifactTemplate): string =>
  t.used === 0
    ? 'Nothing has been made from it.'
    : t.used === 1
      ? 'The artifact made from it stays.'
      : `The ${t.used} artifacts made from it stay.`;

/** A new chat with the template passed in; its agent asks what to do with it. */
export async function openTemplateInChat(t: ArtifactTemplate, chatId: string): Promise<void> {
  await submitChange('chat.spawn', {
    chatId,
    hostId: t.hostId,
    folder: t.folder,
    name: `${t.name} template`,
    prompt: `Artifact template: ${t.name} (templateId ${t.templateId}). Ask me what I'd like to do with it: make something from it, or change it.`,
  });
}
