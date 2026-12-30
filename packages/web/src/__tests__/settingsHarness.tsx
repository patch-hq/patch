// Shared scaffolding for the Settings tests (design/settings-redesign).
//
// Settings is one tab whose page is data on its ref. The harness opens that
// tab in the layout and renders the route in it, as the app does.

import { usePresenceStore, usePreferencesStore, resetModelCatalog } from '@patch/client';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { vi } from 'vitest';
import { render } from '@testing-library/react';
import { useState, type JSX } from 'react';
import type { Ref } from '../model/types.js';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SettingsRoute } from '../routes/SettingsRoute.js';
import { openRef } from '../lib/open.js';
import { focusedRef, focusedTab } from '../model/select.js';
import { ErrorToasts } from '../components/ErrorToasts.js';
import { ConfirmModal } from '../components/ConfirmModal.js';
import { PromptModal } from '../components/PromptModal.js';
import type { Connection } from '@patch/client';
import { setActiveWs } from '../api/ws.js';
import { useUiStore } from '../stores/uiStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { clearHosts } from './presenceHelpers.js';
import { EXPERIMENTAL_ON } from './experimentalOn.js';

export const ME_PAYLOAD = {
  account: { accountId: 'acct-123', userPublicKey: 'acct-123', createdAt: 1 },
  surface: { surfaceId: 'web-dev-1', surfaceKind: 'web', label: 'web:web-dev-1', issuedAt: 2 },
};

export const SETTINGS_PAYLOAD = {
  account: ME_PAYLOAD.account,
  devices: [
    {
      surfaceId: 'web-dev-1',
      surfaceKind: 'web',
      label: 'web:web-dev-1',
      issuedAt: 2,
      status: 'online',
      lastHeartbeat: 1000,
      lastSeenAt: Date.now(),
      isCurrent: true,
    },
    {
      surfaceId: 'mob-7',
      surfaceKind: 'mobile',
      label: 'mobile:pixel',
      issuedAt: 3,
      status: 'offline',
      lastHeartbeat: null,
      lastSeenAt: Date.now(),
      isCurrent: false,
    },
  ],
  push: { tokenCount: 2 },
  daemon: { registered: true, status: 'online', lastConnectedAt: 1700000000000 },
  projectFolders: [],
};

/** A minimal agreeing version report: nothing behind, so no nav pip. */
export const VERSION_PAYLOAD = {
  checkedAt: '2026-07-28T12:00:00.000Z',
  server: {
    version: '0.1.317',
    gitSha: '9b8635f',
    builtAt: null,
    startedAt: '2026-07-28T11:00:00.000Z',
  },
  web: null,
  daemon: null,
  desktop: null,
  android: null,
  clients: [],
  drift: [],
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

type Handler = (url: string, init: RequestInit | undefined) => Response | Promise<Response> | null;

/**
 * Route fetch by URL to the right fixture. `overrides` patch the
 * `/api/settings` payload; `handler` answers first when it returns a Response.
 */
export function makeFetch(overrides: Record<string, unknown> = {}, handler?: Handler) {
  return vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const own = handler?.(u, init);
    if (own) return own;
    if (u.includes('/api/version')) return json(VERSION_PAYLOAD);
    if (u.endsWith('/api/problem-report')) {
      return json({
        repo: 'example/patch',
        reporter: 'Browser',
        developerLogging: false,
        versions: [],
        sources: [],
      });
    }
    if (u.endsWith('/api/permissions/allowances')) return json({ allowances: [] });
    if (u.includes('/api/auth/me')) return json(ME_PAYLOAD);
    if (u.includes('/api/web-bot-auth')) {
      return json({
        ready: true,
        issue: null,
        origin: 'https://patch.example',
        agentUrl: 'https://patch.example/agent',
        directoryUrl: 'https://patch.example/.well-known/http-message-signatures-directory',
        keyId: 'key-123',
      });
    }
    if (u.includes('/api/settings') && (init?.method ?? 'GET') === 'GET') {
      return json({
        ...SETTINGS_PAYLOAD,
        preferences: usePreferencesStore.getState().preferences,
        ...overrides,
      });
    }
    if (u.includes('/api/browser-use')) return json({ hosts: [] });
    if (u.includes('/api/models')) return json({ models: [] });
    if (u.includes('/api/secrets')) return json({ secrets: [] });
    if (u.includes('/api/tv') && (init?.method ?? 'GET') === 'GET') {
      return json({
        bedtimeStart: '22:00',
        bedtimeEnd: '08:00',
        bedtimeEndIsDefault: true,
        pinSet: false,
        lockedReason: null,
        problem: null,
        tvs: [],
      });
    }
    if (u.includes('/api/devices')) {
      return json({ surfaceId: 'vd-new', label: 'Kitchen', token: 'DEVICE-TOKEN-xyz' });
    }
    if (u.includes('/api/auth/daemon/pair/start') || u.includes('/pair/start')) {
      return json({ nonce: 'NONCE-abc123def456', expiresAt: Date.now() + 300_000 });
    }
    // Default OK for actions (revoke).
    return json({ ok: true });
  });
}

function SettingsTab({ page }: { page: string | undefined }): JSX.Element {
  const [tabId] = useState(() => {
    openRef(page === undefined ? { kind: 'settings' } : ({ kind: 'settings', page } as Ref));
    return focusedTab(useLayoutStore.getState()).id;
  });
  const ref = useLayoutStore((s) => focusedRef(s));
  const at = ref.kind === 'settings' ? ref : undefined;
  return <SettingsRoute page={at?.page} setting={at?.setting} tabId={tabId} />;
}

/** The page the focused Settings tab is showing. */
export function settingsPage(): string | undefined {
  const ref = focusedRef(useLayoutStore.getState());
  return ref.kind === 'settings' ? ref.page : undefined;
}

/** The Settings route in a tab on `/settings/<page>`, with the app's toasts and modals beside it. */
export function renderSettings(path = '/settings'): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = path.split('/')[2];
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <SettingsTab page={page} />
        <ErrorToasts />
        <ConfirmModal />
        <PromptModal />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** A live socket that records what it was asked to send. */
export function fakeWs(send: (e: unknown) => void = () => {}): {
  sent: unknown[];
  ws: Connection;
  forceReconnect: ReturnType<typeof vi.fn>;
} {
  const sent: unknown[] = [];
  const forceReconnect = vi.fn();
  const ws = {
    send: (e: unknown) => {
      send(e);
      sent.push(e);
    },
    forceReconnect,
  } as unknown as Connection;
  setActiveWs(ws);
  return { sent, ws, forceReconnect };
}

/**
 * Answers `PATCH /api/settings` as the server does — the merged preferences —
 * recording each patch, so a test can see what an account-wide control wrote.
 */
export function preferencesServer(current: () => Record<string, unknown>): {
  writes: Record<string, unknown>[];
  handler: Handler;
} {
  const writes: Record<string, unknown>[] = [];
  return {
    writes,
    handler: (url, init) => {
      if (!url.includes('/api/settings') || init?.method !== 'PATCH') return null;
      const patch = JSON.parse(String(init.body)) as Record<string, unknown>;
      writes.push(patch);
      const { promptOverrides, ...rest } = patch;
      const now = current();
      // Like the server: prompts are a merge by id, `null` deletes one.
      const merged: Record<string, unknown> = {
        ...(now['promptOverrides'] as Record<string, unknown> | undefined),
      };
      for (const [id, o] of Object.entries((promptOverrides ?? {}) as Record<string, unknown>)) {
        if (o === null) delete merged[id];
        else merged[id] = o;
      }
      return json({ preferences: { ...now, ...rest, promptOverrides: merged } });
    },
  };
}

/**
 * The state every Settings test starts from: no toasts, no pending modal, no
 * host chosen in the switcher, no host reported, both links up and no socket.
 */
export function resetSettingsState(): void {
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  useUiStore.getState().clearToasts();
  // Clear any confirm/prompt left pending by a prior test (resolves its promise).
  useUiStore.getState().resolveConfirm(false);
  useUiStore.getState().resolvePrompt(null);
  // Settings tests start with the experimental features on, so Manager is in the nav.
  usePreferencesStore.setState({
    preferences: {
      ...DEFAULT_SHARED_SETTINGS,
      ...EXPERIMENTAL_ON,
      experimentalInbox: true,
    },
    shared: null,
    details: null,
    error: null,
  });
  clearHosts();
  resetModelCatalog();
  usePresenceStore.getState().setConnection('connected');
  setActiveWs(null);
}
