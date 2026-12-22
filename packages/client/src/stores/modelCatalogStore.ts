// The models a new chat can spawn on (spec/14 § Model selector, spec/02 §
// Model catalogue). The choice is forwarded as the SDK `--model` override on
// spawn (POST /api/chats { model }), so it's a per-chat, spawn-time setting.
//
// The list is LIVE, never a constant in this file: `GET /api/models` →
// server → host → Anthropic's model list, cached host-side on a TTL. A
// hand-maintained array is exactly what went stale (todo: "should regularly
// update models, opus 5 is missing"), so there is none here.
//
// NO FALLBACK: until the catalogue loads it is empty and `status` says why; a
// failed load carries the error. The picker renders that state rather than a
// plausible-looking list that may be wrong.
//
// The model is OPTIONAL on a spawn. Omitted, the chat takes the ACCOUNT's
// default model (spec/04 § Spawn), so this module holds no default id and no
// surface-local last-used — see the note at the foot of the file.

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { api } from '../rest/index.js';
import { usePresenceStore } from './presenceStore.js';

export interface ModelOption {
  /** SDK `options.model` value. */
  id: string;
  label: string;
}

export interface BackendError {
  backend: string;
  code: string;
  message: string;
}

export type ModelCatalogStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface ModelCatalog {
  models: readonly ModelOption[];
  status: ModelCatalogStatus;
  /**
   * Set when `status === 'error'` — the machine-readable code, which the
   * picker turns into a sentence and keeps as its Details (`@patch/wire` error-copy).
   */
  error?: string;
  /**
   * Backends that failed to answer while others did. The models that resolved
   * stay listed, so a missing provider is named in the picker instead of
   * silently absent (spec/02 § Model catalogue).
   */
  backendErrors?: readonly BackendError[];
  /** When the host last read the list from Anthropic (ISO 8601). */
  fetchedAt?: string;
}

const EMPTY: ModelCatalog = { models: [], status: 'idle' };

let catalog: ModelCatalog = EMPTY;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

export function getModelCatalog(): ModelCatalog {
  return catalog;
}

/** The host whose catalogue is loaded, or null before any load. */
export function modelCatalogHostId(): string | null {
  return loadedFor;
}

/** Replace the catalogue (used by `loadModels`, and by tests to seed a state). */
export function setModelCatalog(next: {
  models?: readonly ModelOption[];
  status: ModelCatalogStatus;
  error?: string;
  backendErrors?: readonly BackendError[];
  fetchedAt?: string;
}): void {
  catalog = {
    models: next.models ?? [],
    status: next.status,
    ...(next.error !== undefined ? { error: next.error } : {}),
    ...(next.backendErrors !== undefined && next.backendErrors.length > 0
      ? { backendErrors: next.backendErrors }
      : {}),
    ...(next.fetchedAt !== undefined ? { fetchedAt: next.fetchedAt } : {}),
  };
  emit();
}

/** Back to first-load state — tests only. */
export function resetModelCatalog(): void {
  catalog = EMPTY;
  inFlight = null;
  emit();
}

export function subscribeModelCatalog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** React view of the catalogue — re-renders the picker as it loads / fails. */
export function useModelCatalog(): ModelCatalog {
  return useSyncExternalStore(subscribeModelCatalog, getModelCatalog, getModelCatalog);
}

let inFlight: Promise<void> | null = null;
/** Which host the cached catalogue belongs to — null before any load. */
let loadedFor: string | null = null;

/**
 * Load (or reload) the catalogue from the host. Concurrent callers share one
 * request. Never throws — the failure lands in the catalogue's `error` so the
 * picker can show it.
 */
export function loadModels(hostId: string | null, force = false): Promise<void> {
  // The catalogue is PER HOST (spec/02 § Model catalogue) — `/api/models`
  // requires the host whose catalogue is being read, and rejects a call that
  // names none. Asking without one produced `invalid query` and an empty picker.
  if (!hostId) {
    setModelCatalog({
      models: [],
      status: 'error',
      // A code, like every other value that lands here — the picker is what
      // turns it into a sentence (`@patch/wire` error-copy).
      error: 'no_machine_chosen',
    });
    return Promise.resolve();
  }
  if (inFlight && loadedFor === hostId) return inFlight;
  // A different host means a different catalogue; a cached one must not be
  // shown for it.
  if (!force && catalog.status === 'ready' && loadedFor === hostId) return Promise.resolve();
  loadedFor = hostId;
  setModelCatalog({ models: catalog.models, status: 'loading' });
  // A request superseded by one for another host must neither land its
  // catalogue nor clear the newer request's in-flight slot.
  const req: Promise<void> = api
    .models(hostId)
    .then((res) => {
      if (inFlight !== req) return;
      setModelCatalog({
        models: res.models,
        status: 'ready',
        ...(res.errors !== undefined ? { backendErrors: res.errors } : {}),
        ...(res.fetchedAt !== undefined ? { fetchedAt: res.fetchedAt } : {}),
      });
    })
    .catch((err: unknown) => {
      if (inFlight !== req) return;
      setModelCatalog({
        models: [],
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    })
    .finally(() => {
      if (inFlight === req) inFlight = null;
    });
  inFlight = req;
  return req;
}

// There is deliberately NO surface-local "last used model" here, and no default
// model id. Last-used follows the HOST, not the surface that asked
// (spec/04-chats-and-folders.md § Spawn: "a host records the model of each chat
// spawned on it, so the last-used value follows the host rather than the
// surface that asked"). The host reports it as `host.host.defaultModel`, and
// a spawn that names no model resolves against it on the host.
//
// A browser-local copy plus a hard-coded starting id is what made the surface's
// default win: a first-run browser sent `claude-opus-5` on every spawn and
// overwrote whatever the host was actually last used on.

/** A provider's connected accounts changed; refresh only the visible host. */
export async function refreshModelsForHost(hostId: string): Promise<void> {
  if (loadedFor !== hostId) return;
  if (inFlight) await inFlight;
  if (loadedFor === hostId) await loadModels(hostId, true);
}

/**
 * The catalogue of `hostId`, loaded on mount and again when that host's
 * accounts change (a sign-in or an account running out changes which models
 * can run). Idle while no host is named; `reload` is the retry for a failed read.
 */
export function useHostModels(hostId: string | null): ModelCatalog & { reload: () => void } {
  const catalog = useModelCatalog();
  const accountState = usePresenceStore((s) =>
    JSON.stringify(
      Object.values(hostId ? (s.hosts[hostId]?.accounts ?? {}) : {}).map((a) => [
        a.backendId,
        a.connected,
        a.accounts?.map((x) => [x.id, x.kind, x.connected]),
      ]),
    ),
  );
  const seenAccounts = useRef(accountState);
  useEffect(() => {
    if (hostId === null || hostId === '') return;
    if (seenAccounts.current !== accountState) {
      seenAccounts.current = accountState;
      void refreshModelsForHost(hostId);
    } else void loadModels(hostId);
  }, [hostId, accountState]);
  const reload = (): void => {
    if (hostId) void loadModels(hostId, true);
  };
  if (hostId === null || hostId === '') return { ...EMPTY, reload };
  return {
    ...(modelCatalogHostId() === hostId ? catalog : { ...EMPTY, status: 'loading' }),
    reload,
  };
}
