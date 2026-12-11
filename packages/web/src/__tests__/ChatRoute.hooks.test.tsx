// spec/20-hooks.md § On the user's message — the composer's hook-check flow:
// Checking… while in flight, pass sends silently, advise sends with a note,
// block holds the message behind a card with Use suggestion / Edit / Send
// anyway, and a failed/timed-out hook never holds the message.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { RoutedChat as ChatRoute } from './helpers/routedChat.js';
import { api } from '../api/rest.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { resetOutbox } from '../lib/outbox.js';
import { setActiveWs } from '../api/ws.js';

vi.mock('../api/rest.js', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    getFileContent: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    getFileContentAtHead: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    skills: vi.fn(async () => ({ skills: [] })),
    setGoal: vi.fn(async () => undefined),
    checkHooks: vi.fn(),
  },
}));

function seed(): void {
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'd1',
      permissionMode: 'bypassPermissions' as const,
      name: 'chat',
      folder: 'foo',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      disabled: false,
      lastUpdated: 0,
    },
  ]);
}

/** The turns the composer has put on the socket (it also sends focus and history frames). */
function sentInputs(ws: { send: ReturnType<typeof vi.fn> }) {
  return ws.send.mock.calls.filter(([e]) => (e as { type?: string })?.type === 'chat.input');
}

function renderChat(ws: {
  send: ReturnType<typeof vi.fn>;
  requestHistory?: ReturnType<typeof vi.fn>;
}): ReturnType<typeof render> {
  if (ws) setActiveWs(ws as never);
  return render(
    <MemoryRouter initialEntries={['/chats/c1']}>
      <Routes>
        <Route path="/chats/:chatId" element={<ChatRoute ws={ws as unknown as null} />} />
      </Routes>
    </MemoryRouter>,
  );
}

function typeAndSend(text: string): void {
  const input = screen.getByTestId('composer-input');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

describe('ChatRoute — message hooks', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useUiStore.getState().clearToasts();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
    vi.mocked(api.checkHooks).mockReset();
  });
  afterEach(() => {
    cleanup();
    resetOutbox();
    setActiveWs(null);
  });

  it('a pass sends normally with no card and no note', async () => {
    vi.mocked(api.checkHooks).mockResolvedValue({ decision: 'pass', results: [] });
    seed();
    const ws = { send: vi.fn(), requestHistory: vi.fn() };
    renderChat(ws);
    typeAndSend('hello there');
    await waitFor(() => expect(sentInputs(ws)).not.toHaveLength(0));
    expect(screen.queryByTestId('hook-block-card')).toBeNull();
    expect(screen.queryByTestId('msg-hook-advise')).toBeNull();
    expect(screen.getByTestId('composer-input')).toHaveValue('');
  });

  it('shows Checking… while the request is in flight, then clears it', async () => {
    let resolve!: (v: { decision: 'pass'; results: [] }) => void;
    vi.mocked(api.checkHooks).mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    seed();
    const ws = { send: vi.fn(), requestHistory: vi.fn() };
    renderChat(ws);
    typeAndSend('hello there');
    await waitFor(() => expect(screen.getByTestId('composer-checking')).toBeInTheDocument());
    expect(screen.queryByTestId('send-btn')).toBeNull();
    resolve({ decision: 'pass', results: [] });
    await waitFor(() => expect(screen.queryByTestId('composer-checking')).toBeNull());
    expect(sentInputs(ws)).not.toHaveLength(0);
  });

  it('echoes the message at once, before the check answers, and delivers only after it passes', async () => {
    let resolve!: (v: { decision: 'pass'; results: [] }) => void;
    vi.mocked(api.checkHooks).mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    seed();
    const ws = { send: vi.fn(), requestHistory: vi.fn() };
    renderChat(ws);
    typeAndSend('instant please');
    await waitFor(() =>
      expect(
        useChatStore.getState().timelines['c1']?.some((e) => e.content === 'instant please'),
      ).toBe(true),
    );
    expect(sentInputs(ws)).toHaveLength(0);
    resolve({ decision: 'pass', results: [] });
    await waitFor(() => expect(sentInputs(ws)).toHaveLength(1));
    expect(
      useChatStore.getState().timelines['c1']!.filter((e) => e.content === 'instant please'),
    ).toHaveLength(1);
  });

  it('a block takes the echoed message back out of the stream and sends nothing', async () => {
    let resolve!: (v: Awaited<ReturnType<typeof api.checkHooks>>) => void;
    vi.mocked(api.checkHooks).mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    seed();
    const ws = { send: vi.fn(), requestHistory: vi.fn() };
    renderChat(ws);
    typeAndSend('my hunter2 password');
    await waitFor(() =>
      expect(
        useChatStore.getState().timelines['c1']?.some((e) => e.content === 'my hunter2 password'),
      ).toBe(true),
    );
    resolve({
      decision: 'block',
      results: [
        {
          hookId: 'hook_b',
          hookName: 'no secrets',
          status: 'ok',
          decision: 'block',
          durationMs: 5,
        },
      ],
    });
    await screen.findByTestId('hook-block-card');
    expect(
      useChatStore.getState().timelines['c1']?.some((e) => e.content === 'my hunter2 password'),
    ).toBe(false);
    expect(sentInputs(ws)).toHaveLength(0);
  });

  it('an advise result sends the message and attaches an expandable note', async () => {
    vi.mocked(api.checkHooks).mockResolvedValue({
      decision: 'advise',
      results: [
        {
          hookId: 'hook_a',
          hookName: 'tone check',
          status: 'ok',
          decision: 'advise',
          analysis: 'a little blunt',
          durationMs: 5,
        },
      ],
    });
    seed();
    const ws = { send: vi.fn(), requestHistory: vi.fn() };
    renderChat(ws);
    typeAndSend('do it now');
    await waitFor(() => expect(sentInputs(ws)).not.toHaveLength(0));
    const note = await screen.findByTestId('msg-hook-advise');
    expect(note).toHaveTextContent('tone check');
    expect(screen.queryByTestId('msg-hook-advise-body')).toBeNull();
    fireEvent.click(screen.getByTestId('msg-hook-advise-toggle'));
    expect(screen.getByTestId('msg-hook-advise-body')).toHaveTextContent('a little blunt');
  });

  it('a block holds the message, shows the card, and Edit just closes it', async () => {
    vi.mocked(api.checkHooks).mockResolvedValue({
      decision: 'block',
      results: [
        {
          hookId: 'hook_b',
          hookName: 'no secrets',
          status: 'ok',
          decision: 'block',
          analysis: 'looks like a password',
          suggestion: 'my [redacted] password',
          durationMs: 5,
        },
      ],
    });
    seed();
    const ws = { send: vi.fn(), requestHistory: vi.fn() };
    renderChat(ws);
    typeAndSend('my hunter2 password');
    const card = await screen.findByTestId('hook-block-card');
    expect(card).toHaveTextContent('no secrets');
    expect(card).toHaveTextContent('looks like a password');
    expect(sentInputs(ws)).toHaveLength(0);
    expect(screen.getByTestId('composer-input')).toHaveValue('my hunter2 password');
    fireEvent.click(screen.getByTestId('hook-block-edit'));
    expect(screen.queryByTestId('hook-block-card')).toBeNull();
    expect(screen.getByTestId('composer-input')).toHaveValue('my hunter2 password');
    expect(sentInputs(ws)).toHaveLength(0);
  });

  it('Use suggestion replaces the composer text without sending', async () => {
    vi.mocked(api.checkHooks).mockResolvedValue({
      decision: 'block',
      results: [
        {
          hookId: 'hook_b',
          hookName: 'no secrets',
          status: 'ok',
          decision: 'block',
          analysis: 'looks like a password',
          suggestion: 'my [redacted] password',
          durationMs: 5,
        },
      ],
    });
    seed();
    const ws = { send: vi.fn(), requestHistory: vi.fn() };
    renderChat(ws);
    typeAndSend('my hunter2 password');
    await screen.findByTestId('hook-block-card');
    fireEvent.click(screen.getByTestId('hook-use-suggestion-hook_b'));
    expect(screen.queryByTestId('hook-block-card')).toBeNull();
    expect(screen.getByTestId('composer-input')).toHaveValue('my [redacted] password');
    expect(sentInputs(ws)).toHaveLength(0);
  });

  it('Send anyway sends the original text and skips a second check', async () => {
    vi.mocked(api.checkHooks).mockResolvedValue({
      decision: 'block',
      results: [
        {
          hookId: 'hook_b',
          hookName: 'no secrets',
          status: 'ok',
          decision: 'block',
          analysis: 'looks like a password',
          durationMs: 5,
        },
      ],
    });
    seed();
    const ws = { send: vi.fn(), requestHistory: vi.fn() };
    renderChat(ws);
    typeAndSend('my hunter2 password');
    await screen.findByTestId('hook-block-card');
    fireEvent.click(screen.getByTestId('hook-block-send-anyway'));
    await waitFor(() => expect(sentInputs(ws)).not.toHaveLength(0));
    expect(vi.mocked(api.checkHooks)).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('hook-block-card')).toBeNull();
    const sent = sentInputs(ws)[0]?.[0] as { message?: string };
    expect(sent.message).toBe('my hunter2 password');
  });

  it('a failed hook never holds the message: it sends with a failure note', async () => {
    vi.mocked(api.checkHooks).mockResolvedValue({
      decision: 'advise',
      results: [
        {
          hookId: 'hook_c',
          hookName: 'broken hook',
          status: 'failed',
          error: 'command exited non-zero: boom',
          durationMs: 5,
        },
      ],
    });
    seed();
    const ws = { send: vi.fn(), requestHistory: vi.fn() };
    renderChat(ws);
    typeAndSend('hello');
    await waitFor(() => expect(sentInputs(ws)).not.toHaveLength(0));
    expect(screen.queryByTestId('hook-block-card')).toBeNull();
    fireEvent.click(await screen.findByTestId('msg-hook-advise-toggle'));
    expect(screen.getByTestId('msg-hook-advise-body')).toHaveTextContent('Hook failed');
    expect(screen.getByTestId('msg-hook-advise-body')).toHaveTextContent('boom');
  });

  it('a timed-out hook never holds the message either', async () => {
    vi.mocked(api.checkHooks).mockResolvedValue({
      decision: 'advise',
      results: [{ hookId: 'hook_d', hookName: 'slow hook', status: 'timeout', durationMs: 15000 }],
    });
    seed();
    const ws = { send: vi.fn(), requestHistory: vi.fn() };
    renderChat(ws);
    typeAndSend('hello');
    await waitFor(() => expect(sentInputs(ws)).not.toHaveLength(0));
    expect(screen.queryByTestId('hook-block-card')).toBeNull();
    expect(await screen.findByTestId('msg-hook-advise')).toHaveTextContent('slow hook');
  });
});
