// The models a new chat can spawn on (spec/14 § Model selector, spec/02 § Model
// catalogue). The catalogue belongs to a HOST: one entry per host, each with its
// own status, models, error and in-flight request. The list is live
// (`GET /api/models`, cached host-side) — there is no baked-in array and no
// fallback: until a host's list loads it is empty and `status` says why.
//
// The store owns loading. A host is read on its first subscriber, read again
// when that host's accounts change (a sign-in or an account running out changes
// which models can run), and re-read on `reload` after a failure.

import { useEffect } from 'react';
import { create } from 'zustand';
import { api } from '../rest/index.js';
import { usePresenceStore, type HostPresence } from './presenceStore.js';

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

export interface HostCatalog {
  models: readonly ModelOption[];
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** Set when `status === 'error'` — the code the picker turns into a sentence (`@patch/wire` error-copy). */
  error?: string;
  /** Backends that failed while others answered, so a missing provider is named rather than silently absent. */
  backendErrors?: readonly BackendError[];
  /** When the host last read the list from its backends (ISO 8601). */
  fetchedAt?: string;
}

const IDLE: HostCatalog = { models: [], status: 'idle' };

const useCatalogues = create<Record<string, HostCatalog>>(() => ({}));
const requests = new Map<string, Promise<void>>();
const accountsSeen = new Map<string, string>();

function set(hostId: string, catalog: HostCatalog): void {
  useCatalogues.setState({ [hostId]: catalog });
}

/** What decides which models a host can run: its backends and their accounts. */
function accountsOf(host: HostPresence | undefined): string {
  return JSON.stringify(
    Object.values(host?.accounts ?? {}).map((a) => [
      a.backendId,
      a.connected,
      a.accounts?.map((x) => [x.id, x.kind, x.connected]),
    ]),
  );
}

function load(hostId: string): void {
  accountsSeen.set(hostId, accountsOf(usePresenceStore.getState().hosts[hostId]));
  set(hostId, { models: useCatalogues.getState()[hostId]?.models ?? [], status: 'loading' });
  // A superseded request must not land over the newer one.
  const req: Promise<void> = api
    .models(hostId)
    .then((res) => {
      if (requests.get(hostId) !== req) return;
      if (!Array.isArray(res.models)) throw new Error('models response has no models list');
      set(hostId, {
        models: res.models,
        status: 'ready',
        ...(res.errors !== undefined ? { backendErrors: res.errors } : {}),
        ...(res.fetchedAt !== undefined ? { fetchedAt: res.fetchedAt } : {}),
      });
    })
    .catch((err: unknown) => {
      if (requests.get(hostId) !== req) return;
      set(hostId, {
        models: [],
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    })
    .finally(() => {
      if (requests.get(hostId) === req) requests.delete(hostId);
    });
  requests.set(hostId, req);
}

usePresenceStore.subscribe((state) => {
  for (const [hostId, seen] of accountsSeen) {
    if (accountsOf(state.hosts[hostId]) !== seen) load(hostId);
  }
});

/** The host's catalogue as last loaded. Reads only — a caller that needs it loaded subscribes with `useHostModels`. */
export function getHostModels(hostId: string): HostCatalog {
  return useCatalogues.getState()[hostId] ?? IDLE;
}

/**
 * The catalogue of `hostId`: idle while no host is named, otherwise loaded on
 * first use and kept for the session. `reload` is the retry for a failed read.
 */
export function useHostModels(hostId: string | null): HostCatalog & { reload: () => void } {
  const catalog = useCatalogues((s) => (hostId ? s[hostId] : undefined)) ?? IDLE;
  const known = catalog.status !== 'idle';
  useEffect(() => {
    if (hostId && !known) load(hostId);
  }, [hostId, known]);
  return { ...catalog, reload: () => hostId && load(hostId) };
}

/** Seed a host's catalogue — tests and the dev harness, which have no backend. */
export function setHostModels(hostId: string, catalog: Partial<HostCatalog>): void {
  set(hostId, { ...IDLE, ...catalog });
}

/** Back to first-load state — tests only. */
export function resetModelCatalog(): void {
  requests.clear();
  accountsSeen.clear();
  useCatalogues.setState(useCatalogues.getInitialState(), true);
}
