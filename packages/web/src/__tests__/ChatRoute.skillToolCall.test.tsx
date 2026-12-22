// spec/14 ## Main chat panel — a `Skill` tool call's row names the skill and
// links to its own `SKILL.md`, the same Edit-link mechanism the Jobs view's
// Skill field already offers (`resolveSkillLink`, `openFileInBrowser`). A
// skill living outside the chat's folder (host-wide) states why instead
// of offering a link that would 404 — same containment rule, same UX.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RoutedChat as ChatRoute } from './helpers/routedChat.js';
import { useChatStore, usePresenceStore } from '@patch/client';
import { resetOutbox } from '../lib/outbox.js';
import { useUiStore } from '../stores/uiStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { setActiveWs } from '../api/ws.js';

const skillsMock = vi.fn();

vi.mock('../api/rest.js', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    getFileContent: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    getFileContentAtHead: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    skills: (...args: unknown[]) => skillsMock(...args),
    setGoal: vi.fn(async () => undefined),
    setReminder: vi.fn(async () => undefined),
  },
}));

const NOW = 1_800_000_000_000;

function seed(folder = '/home/tom/projects/bus'): void {
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'd1',
      permissionMode: 'bypassPermissions' as const,
      name: 'deploy',
      folder,
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      disabled: false,
      lastUpdated: 0,
      lastActivityAt: 0,
      goalSet: null,
      reminder: null,
      pendingWake: null,
      todos: [],
    },
  ]);
}

function renderChat(): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/chats/c1']}>
        <Routes>
          <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('ChatRoute — Skill tool call', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    useChatStore.getState()._reset();
    useChatStore.getState().show('c1');
    useUiStore.getState().clearToasts();
    useLayoutStore.setState(useLayoutStore.getInitialState(), true);
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
    skillsMock.mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    resetOutbox();
    setActiveWs(null);
  });

  it('shows the reason instead of a link when the skill lives outside the chat folder', async () => {
    skillsMock.mockResolvedValue({
      skills: ['plant'],
      paths: { plant: '/home/tom/.claude/skills/plant.md' },
      descriptions: { plant: 'Sow what is in season.' },
    });
    seed();
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'Skill',
      args: { skill: 'plant' },
      callId: 'call-1',
    });
    renderChat();

    screen.getByTestId('tool-call-summary').click();
    const reason = await screen.findByTestId('tool-call-skill-unavailable');
    expect(reason.textContent).toContain('outside this folder');
    expect(screen.queryByTestId('tool-call-skill-link')).toBeNull();
  });

  it('draws a skill it cannot open as an inert chip whose tooltip says why', async () => {
    skillsMock.mockResolvedValue({
      skills: ['process-bits'],
      paths: { 'process-bits': '/home/tom/.claude/skills/process-bits/SKILL.md' },
      descriptions: {},
    });
    seed();
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'user',
      content: 'then run /process-bits',
    } as never);
    renderChat();

    const chip = await screen.findByTestId('msg-skill-chip-inert');
    expect(chip.textContent).toBe('Process bits');
    expect(chip.getAttribute('title')).toContain('outside this folder');
    expect(screen.queryByTestId('msg-skill-link')).toBeNull();
  });
});
