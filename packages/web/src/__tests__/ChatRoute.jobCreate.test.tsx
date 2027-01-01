// spec/14 ## Main chat panel — a `patch_job_*` call changes what runs on a
// schedule, so its row announces itself instead of collapsing into the same
// one-liner an `ls` gets. Reported 11 Sep 2026: a chat created a 30-minute
// recurring job and the user "didn't see anything at all".

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { RoutedChat as ChatRoute } from './helpers/routedChat.js';
import { useChatStore, usePresenceStore } from '@patch/client';
import { resetOutbox } from '../lib/outbox.js';
import { useUiStore } from '../stores/uiStore.js';
import { setActiveWs } from '../api/ws.js';
import { api } from '../api/rest.js';
import { focusedRef } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { describeTrigger } from '@patch/wire';

vi.mock('../api/rest.js', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    getFileContent: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    getJob: vi.fn(async () => ({ id: 'j_bus', name: 'bus check' })),
    getFileContentAtHead: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    skills: vi.fn(async () => ({ skills: [] })),
    setGoal: vi.fn(async () => undefined),
    setReminder: vi.fn(async () => undefined),
  },
}));

const NOW = 1_800_000_000_000;

function seed(): void {
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'd1',
      permissionMode: 'bypassPermissions' as const,
      name: 'doorbell',
      folder: 'foo',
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
  return render(
    <MemoryRouter initialEntries={['/chats/c1']}>
      <Routes>
        <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
      </Routes>
    </MemoryRouter>,
  );
}

const JOB = {
  id: 'j_01M284TE41TMF4BB0FBC8DT4EA',
  name: 'Doorbell watch',
  enabled: true,
  trigger: { type: 'cron', expression: '0,30 8-20 * * *', timezone: 'Europe/London' },
  action: { type: 'spawn', hostId: 'd1', folder: '/home/x', prompt: 'watch' },
};

function emitCreate(result: unknown): void {
  useChatStore.getState().applyEvent({
    type: 'chat.tool_call',
    chatId: 'c1',
    seq: 1,
    tool: 'mcp__patch__patch_job_create',
    args: { name: 'Doorbell watch', trigger: JOB.trigger },
    callId: 'call-1',
  });
  useChatStore.getState().applyEvent({
    type: 'chat.tool_result',
    chatId: 'c1',
    seq: 2,
    callId: 'call-1',
    result,
  } as never);
}

describe('ChatRoute — patch_job_* rows', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    useChatStore.getState()._reset();
    useChatStore.getState().show('c1');
    useUiStore.getState().clearToasts();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    resetOutbox();
    setActiveWs(null);
  });

  it('announces a created job with its name, schedule and a link to it', () => {
    seed();
    emitCreate({ jobId: JOB.id, job: JOB });
    renderChat();
    expect(screen.getByTestId('tool-call-summary').textContent).toContain('Job created');
    const row = screen.getAllByTestId('tool-call')[0];
    expect(row?.textContent).toContain('Doorbell watch');
    // The schedule uses the SAME derivation the Jobs list uses, so a job reads
    // identically in both places — including where describeCron falls back to
    // the raw expression, as it does for this one.
    expect(screen.getByTestId('tool-source').textContent).toBe(
      `Jobs · ${describeTrigger(JOB.trigger as Parameters<typeof describeTrigger>[0])}`,
    );
    expect(screen.getByTestId('tool-call-job-link').getAttribute('href')).toBe(
      `/app/jobs/${JOB.id}`,
    );
  });

  it('reads the job out of an MCP text block, not just a direct object', () => {
    seed();
    emitCreate({ content: [{ type: 'text', text: JSON.stringify({ jobId: JOB.id, job: JOB }) }] });
    renderChat();
    expect(screen.getByTestId('tool-call-summary').textContent).toContain('Job created');
    expect(screen.getByTestId('tool-call-job-link').getAttribute('href')).toBe(
      `/app/jobs/${JOB.id}`,
    );
  });

  it('still announces the change when there is no usable result', () => {
    seed();
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'mcp__patch__patch_job_disable',
      args: { jobId: JOB.id },
      callId: 'call-1',
    });
    renderChat();
    expect(screen.getByTestId('tool-call-summary').textContent).toContain('Job disabled');
    // The id came from the args, so the row can still be followed to the job.
    expect(screen.getByTestId('tool-call-job-link').getAttribute('href')).toBe(
      `/app/jobs/${JOB.id}`,
    );
  });

  it('leaves a non-job patch tool on the ordinary collapsed row', () => {
    seed();
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'mcp__patch__patch_job_list',
      args: {},
      callId: 'call-1',
    });
    renderChat();
    expect(document.querySelector('[data-job]')).toBeNull();
  });
});

describe('ChatRoute — job bar', () => {
  function seedJobChat(jobId: string | null): void {
    useChatStore.getState().hydrate([
      {
        chatId: 'c1',
        hostId: 'd1',
        permissionMode: 'bypassPermissions' as const,
        name: 'bus check',
        folder: 'foo',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: 0,
        lastActivityAt: 0,
        jobId,
        // This year's: a date in another year is shown with its year.
        lastUserActivity: Date.UTC(new Date().getFullYear(), 9, 21, 12, 53),
      },
    ]);
  }

  function renderJobChat(): ReturnType<typeof render> {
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

  beforeEach(() => {
    useChatStore.getState()._reset();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
  });
  afterEach(() => {
    cleanup();
    setActiveWs(null);
  });

  it('links a job-created chat to its job', async () => {
    seedJobChat('j_bus');
    renderJobChat();
    expect(screen.getByTestId('job-bar')).toBeInTheDocument();
    expect(screen.getByTestId('job-bar-link')).toBeInTheDocument();
    expect(
      await screen.findByText(/Run by "bus check" job · 21 Oct \d{2}:\d{2}/),
    ).toBeInTheDocument();
  });

  it('opens the job in a new tab', () => {
    seedJobChat('j_bus');
    renderJobChat();
    fireEvent.click(screen.getByTestId('job-bar-link'));
    expect(focusedRef(useLayoutStore.getState())).toEqual({ kind: 'job', jobId: 'j_bus' });
  });

  it('names the job that ran the chat', async () => {
    seedJobChat('j_bus');
    renderJobChat();
    expect(await screen.findByText(/^Run by "bus check" job · /)).toBeInTheDocument();
    expect(api.getJob).toHaveBeenCalledWith('j_bus');
  });

  it('shows no bar on an ordinary chat', () => {
    seedJobChat(null);
    renderJobChat();
    expect(screen.queryByTestId('job-bar')).not.toBeInTheDocument();
  });

  it('hides the bar when dismissed', async () => {
    seedJobChat('j_bus');
    renderJobChat();
    fireEvent.click(screen.getByTestId('job-bar-dismiss'));
    expect(screen.queryByTestId('job-bar')).not.toBeInTheDocument();
  });
});
