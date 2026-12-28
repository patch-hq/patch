// Settings → Memories: Claude Code's memories, one list for the whole account
// (spec/02 § Memories). The list is read from the server a page at a time, a
// memory's text when it is opened, and nothing is patched locally: an edit or a
// delete goes to the server and the list is read again.

import { usePresenceStore, usePreferencesStore, requirePreferences } from '@patch/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, fireEvent, act } from '@testing-library/react';
import type { MemoryDetail } from '@patch/wire';
import { scopeLabel } from '../routes/settings/MemoriesRows.js';
import { MEMORIES_CHANGED_EVENT } from '../connection/accountEvents.js';
import { setActiveWs } from '../api/ws.js';
import {
  json,
  makeFetch,
  preferencesServer,
  renderSettings,
  resetSettingsState,
} from './settingsHarness.js';

const PAGE = 50;

const ROLE: MemoryDetail = {
  id: 'm-role',
  scope: 'account',
  file: 'user_role.md',
  name: 'User role',
  description: 'Tom is a contractor',
  memoryType: 'user',
  body: 'Tom works for WPP.',
  updatedAt: Date.UTC(2026, 8, 20),
};
const TESTS: MemoryDetail = {
  id: 'm-tests',
  scope: 'github.com/org/patch',
  file: 'project_tests.md',
  name: 'Run tests capped',
  description: 'Always cap vitest memory',
  memoryType: 'project',
  body: 'Use systemd-run with MemoryMax.',
  updatedAt: Date.UTC(2026, 8, 19),
};
const GARDEN: MemoryDetail = {
  id: 'm-garden',
  scope: 'garden',
  file: 'project_beds.md',
  name: 'Raised beds',
  description: 'Four beds by the fence',
  memoryType: 'project',
  body: 'Beds are 1.2m wide.',
  updatedAt: Date.UTC(2026, 8, 18),
};

/** The server's side of the memories API, over a list the test can change. */
function memoriesServer(initial: MemoryDetail[]) {
  const state = {
    all: [...initial],
    lists: [] as string[],
    puts: [] as unknown[],
    deletes: [] as string[],
    refuse: false,
  };
  const handler = (url: string, init: RequestInit | undefined): Response | null => {
    const u = new URL(url, 'http://x');
    if (!u.pathname.startsWith('/api/memories')) return null;
    const id = u.pathname.split('/')[3];
    const method = init?.method ?? 'GET';
    if (id === undefined) {
      state.lists.push(u.search);
      if (state.refuse) return json({ error: 'refused', message: 'refused' }, 500);
      const q = (u.searchParams.get('q') ?? '').toLowerCase();
      const type = u.searchParams.get('type');
      const scope = u.searchParams.get('scope');
      const offset = Number(u.searchParams.get('offset') ?? 0);
      const hits = state.all.filter(
        (m) =>
          (type === null || m.memoryType === type) &&
          (scope === null || m.scope === scope) &&
          (q === '' || `${m.name} ${m.description} ${m.body}`.toLowerCase().includes(q)),
      );
      const counts = new Map<string, number>();
      for (const m of state.all) counts.set(m.scope, (counts.get(m.scope) ?? 0) + 1);
      return json({
        entries: hits.slice(offset, offset + PAGE).map(({ body: _b, ...rest }) => rest),
        total: hits.length,
        scopes: [...counts].map(([s, count]) => ({ scope: s, count })),
      });
    }
    const memory = state.all.find((m) => m.id === id);
    if (!memory) return json({ error: 'not_found', message: 'no such memory' }, 404);
    if (method === 'PUT') {
      const body = (JSON.parse(String(init?.body)) as { body: string }).body;
      state.puts.push({ id, body });
      memory.body = body;
      memory.updatedAt += 1;
      return json({ ok: true });
    }
    if (method === 'DELETE') {
      state.deletes.push(id);
      state.all = state.all.filter((m) => m.id !== id);
      return json({ ok: true });
    }
    return json(memory);
  };
  return { state, handler };
}

async function openPage(all: MemoryDetail[], memoryEnabled = true) {
  const server = memoriesServer(all);
  const prefs = preferencesServer(() => requirePreferences() as never);
  vi.stubGlobal(
    'fetch',
    makeFetch({}, (u, init) => server.handler(u, init) ?? prefs.handler(u, init)),
  );
  usePreferencesStore.setState({
    preferences: {
      ...requirePreferences(),
      harnessMemoryEnabled: memoryEnabled,
    },
  });
  renderSettings('/settings/memories');
  await waitFor(() => expect(screen.getByTestId('settings-memories')).toBeInTheDocument());
  return { server, prefs };
}

beforeEach(() => {
  resetSettingsState();
  usePresenceStore.getState().setHostOnline('d1', true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setActiveWs(null);
});

describe('Settings → Memories — before the list is here', () => {
  it('says why it could not be read with Retry, is waiting with the link down, and Retry asks again', async () => {
    const server = memoriesServer([ROLE]);
    server.state.refuse = true;
    const prefs = preferencesServer(() => requirePreferences() as never);
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u, init) => server.handler(u, init) ?? prefs.handler(u, init)),
    );
    renderSettings('/settings/memories');
    expect(await screen.findByTestId('memory-error')).toHaveTextContent('refused');
    act(() => usePresenceStore.getState().setConnection('offline'));
    expect(screen.getByTestId('memory-error')).toHaveTextContent("Opens when you're back online");
    act(() => usePresenceStore.getState().setConnection('connected'));
    server.state.refuse = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('memory-project')).toBeInTheDocument();
  });
});

describe('Settings → Memories — the switch', () => {
  it('reflects the shared memory setting and writes a change to the server', async () => {
    const { prefs } = await openPage([], false);
    const toggle = screen.getByTestId('harness-memory-enabled') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    await waitFor(() => expect(prefs.writes).toContainEqual({ harnessMemoryEnabled: true }));
  });
});

describe('Settings → Memories — the entries', () => {
  it('says there are no memories rather than showing an empty list, and names no host', async () => {
    await openPage([]);
    expect(await screen.findByTestId('memory-empty')).toHaveTextContent('No memories yet');
    expect(screen.queryByTestId('settings-host-switch')).toBeNull();
  });

  it('groups entries by project, and opens the first with its text', async () => {
    await openPage([GARDEN, ROLE, TESTS]);
    const list = await screen.findByTestId('memory-list');
    const projects = Array.from(list.querySelectorAll('.set-mem-proj .set-label')).map(
      (el) => el.textContent,
    );
    expect(projects).toEqual(['garden', 'About you', 'patch']);
    expect(screen.getByTestId(`memory-${ROLE.id}`)).toHaveTextContent('Tom is a contractor');
    expect(await screen.findByTestId('memory-rendered')).toHaveTextContent('Beds are 1.2m wide.');
  });

  it('clicking an entry reads and shows its text', async () => {
    await openPage([ROLE, TESTS, GARDEN]);
    fireEvent.click(await screen.findByTestId(`memory-${TESTS.id}`));
    expect(screen.getByTestId(`memory-${TESTS.id}`)).toHaveClass('on');
    await waitFor(() =>
      expect(screen.getByTestId('memory-rendered')).toHaveTextContent('Use systemd-run'),
    );
    expect(screen.getByTestId('memory-meta')).toHaveTextContent('project · patch');
  });

  it('search and the type and project filters are asked of the server, not done on a page of it', async () => {
    const { server } = await openPage([ROLE, TESTS, GARDEN]);
    await screen.findByTestId('memory-list');
    fireEvent.change(screen.getByTestId('memory-search'), { target: { value: 'FENCE' } });
    await waitFor(() => expect(server.state.lists.at(-1)).toContain('q=FENCE'));
    await waitFor(() => expect(screen.queryByTestId(`memory-${ROLE.id}`)).toBeNull());
    expect(screen.getByTestId(`memory-${GARDEN.id}`)).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('memory-search'), {
      target: { value: 'nothing like this' },
    });
    expect(await screen.findByTestId('memory-empty')).toHaveTextContent('No matches');
    fireEvent.change(screen.getByTestId('memory-search'), { target: { value: '' } });
    fireEvent.click(await screen.findByTestId('memory-filter-user'));
    await waitFor(() => expect(server.state.lists.at(-1)).toContain('type=user'));
    await waitFor(() => expect(screen.queryByTestId(`memory-${TESTS.id}`)).toBeNull());
    fireEvent.click(screen.getByTestId('memory-filter-All'));
    fireEvent.change(await screen.findByTestId('memory-project'), {
      target: { value: 'github.com/org/patch' },
    });
    await waitFor(() =>
      expect(server.state.lists.at(-1)).toContain('scope=github.com%2Forg%2Fpatch'),
    );
  });

  it('reads a thousand memories a page at a time', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({
      ...TESTS,
      id: `m${i}`,
      file: `m${i}.md`,
      name: `Memory ${i}`,
    }));
    const { server } = await openPage(many);
    await screen.findByTestId('memory-list');
    expect(document.querySelectorAll('.set-mem-item')).toHaveLength(PAGE);
    expect(server.state.lists).toHaveLength(1);
    fireEvent.click(screen.getByTestId('memory-more'));
    await waitFor(() => expect(server.state.lists.at(-1)).toContain('offset=50'));
    await waitFor(() => expect(screen.getByTestId('memory-m99')).toBeInTheDocument());
    expect(screen.getByTestId('memory-more')).toHaveTextContent('900 left');
  });

  it('an edited entry is sent to the server on blur, and unchanged text sends nothing', async () => {
    const { server } = await openPage([ROLE]);
    fireEvent.click(await screen.findByTestId('memory-edit'));
    fireEvent.blur(screen.getByTestId('memory-body'));
    expect(server.state.puts).toEqual([]);
    fireEvent.click(await screen.findByTestId('memory-edit'));
    const body = screen.getByTestId('memory-body');
    fireEvent.change(body, { target: { value: 'Tom works for himself.' } });
    fireEvent.blur(body);
    await waitFor(() =>
      expect(server.state.puts).toEqual([{ id: ROLE.id, body: 'Tom works for himself.' }]),
    );
    await waitFor(() =>
      expect(screen.getByTestId('memory-rendered')).toHaveTextContent('Tom works for himself.'),
    );
  });

  it('⌘↵ saves without leaving the box; a bare ↵ does not', async () => {
    const { server } = await openPage([ROLE]);
    fireEvent.click(await screen.findByTestId('memory-edit'));
    const body = screen.getByTestId('memory-body');
    fireEvent.change(body, { target: { value: 'Line one' } });
    fireEvent.keyDown(body, { key: 'Enter' });
    expect(server.state.puts).toEqual([]);
    fireEvent.keyDown(body, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(server.state.puts).toHaveLength(1));
  });

  it('Delete asks first, then deletes on the server and the entry goes when the list is read again', async () => {
    const { server } = await openPage([ROLE, TESTS]);
    fireEvent.click(await screen.findByTestId(`memory-${ROLE.id}-remove`));
    expect(await screen.findByTestId('confirm-modal')).toHaveTextContent(
      'Delete “User role” from every host?',
    );
    fireEvent.click(screen.getByTestId('confirm-cancel'));
    await act(async () => {});
    expect(server.state.deletes).toEqual([]);
    fireEvent.click(screen.getByTestId(`memory-${ROLE.id}-remove`));
    fireEvent.click(await screen.findByTestId('confirm-ok'));
    await waitFor(() => expect(server.state.deletes).toEqual([ROLE.id]));
    await waitFor(() => expect(screen.queryByTestId(`memory-${ROLE.id}`)).toBeNull());
  });

  it('reads the list again when the server says memories changed', async () => {
    const { server } = await openPage([ROLE]);
    await screen.findByTestId(`memory-${ROLE.id}`);
    server.state.all.push(GARDEN);
    act(() => void window.dispatchEvent(new Event(MEMORIES_CHANGED_EVENT)));
    expect(await screen.findByTestId(`memory-${GARDEN.id}`)).toBeInTheDocument();
  });
});

describe('scopeLabel', () => {
  it('is the project’s last segment, and "About you" for the account’s own', () => {
    expect(scopeLabel('account')).toBe('About you');
    expect(scopeLabel('github.com/org/patch')).toBe('patch');
    expect(scopeLabel('garden')).toBe('garden');
  });
});
