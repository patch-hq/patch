// Regression: ChatRoute must NOT throw React #185 (depth guard) when the
// timelines map has no entry for the active chatId. The bug was the
// selector returning a fresh `[]` on every call, breaking Object.is and
// causing infinite re-render. Hoisted EMPTY_TIMELINE fixes it.

import { markDictatedSend } from '../lib/dictatedSends.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatRoute } from '../routes/ChatRoute.js';
import { api, ApiError, type ChatSummaryRow } from '../api/rest.js';
import * as copyImage from '../lib/copyImage.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { deliveryTracker } from '../lib/deliveryTracker.js';
import { permissionDeliveryTracker } from '../lib/permissionDeliveryTracker.js';
import { useToolsStore } from '../stores/toolsStore.js';
import { setActiveWs } from '../api/ws.js';
import type { ChatEventEntry } from '../stores/chatStore.js';
import type { ChatGoalEvent, ChatStatusInfo, WireEvent } from '@patch/wire';
import { toastText } from './helpers/errorTitle.js';

// G3-1/G3-4: opening the diff for a tool-call line fetches the FULL current
// on-disk file content (modified side) from the host so Save commits a whole
// file, not just the agent's edit hunk. Mock the content fetch.
// `ApiError` is kept REAL (re-exported from the actual module): ChatNotFound
// tells a 404 from any other failure with `instanceof`, so a stubbed class
// would never match and every failure would read as "chat not found".
vi.mock('../api/rest.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/rest.js')>();
  return {
    ApiError: actual.ApiError,
    api: {
      chatJobTicks: vi.fn(async () => ({ jobs: [] })),
      // The Manager's model pill names its model, so it reads the catalogue.
      models: vi.fn(async () => ({ models: [], fetchedAt: '' })),
      getNotifications: vi.fn(async () => ({ items: [], unread: 0 })),
      getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
      markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
      getFileContent: vi.fn(async (_chatId: string, _path: string) => ({
        path: _path,
        content: 'const a = 2;\nconst b = 3;\n',
        size: 0,
      })),
      getFileContentAtHead: vi.fn(async (_chatId: string, _path: string) => ({
        path: _path,
        content: 'const a = 1;\nconst b = 3;\n',
        size: 0,
      })),
      // Looked up by ChatNotFound once the roster has landed without this chat.
      getChat: vi.fn((_chatId: string): Promise<unknown> => {
        throw new Error('api.getChat not stubbed for this test');
      }),
      checkHooks: vi.fn(async () => ({ decision: 'pass' as const, results: [] })),
      getJob: vi.fn(async (id: string) => ({ id, name: 'Test job' })),
    },
  };
});

function wsMock(send: ReturnType<typeof vi.fn>): Parameters<typeof ChatRoute>[0]['ws'] {
  return { send, requestHistory() {} } as unknown as Parameters<typeof ChatRoute>[0]['ws'];
}

function seedChat(
  chatId: string,
  timeline: ChatEventEntry[],
  opts: {
    jobId?: string;
    chatStatus?: ChatStatusInfo;
    permissionMode?: 'bypassPermissions' | 'default';
  } = {},
): void {
  useChatStore.getState().hydrate([
    {
      chatId,
      hostId: 'd1',
      permissionMode: opts.permissionMode ?? ('bypassPermissions' as const),
      name: chatId,
      folder: 'foo',
      chatStatus: opts.chatStatus ?? { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      disabled: false,
      lastUpdated: 0,
      ...(opts.jobId !== undefined ? { jobId: opts.jobId } : {}),
    },
  ]);
  useChatStore.setState((s) => ({ timelines: { ...s.timelines, [chatId]: timeline } }));
}

// The card's own Approve button. "Approve all outstanding" is only drawn when
// the chat has more than one request outstanding (spec/14 § Permission
// prompts), so a single-card test resolves through this.
function clickApprove(card: HTMLElement = screen.getByTestId('permission')): void {
  const [approveBtn] = card.querySelectorAll('button');
  fireEvent.click(approveBtn!);
}

function renderChat(chatId: string, ws: Parameters<typeof ChatRoute>[0]['ws'] = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/chats/${chatId}`]}>
        <Routes>
          <Route path="/chats/:chatId" element={<ChatRoute ws={ws} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('ChatRoute regression', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useUiStore.getState().clearToasts();
    useUiStore.getState().clearFileDiff();
    useUiStore.setState({ pendingDiffByChat: {} });
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
  });
  afterEach(() => {
    cleanup();
    deliveryTracker.reset();
    permissionDeliveryTracker.reset();
    setActiveWs(null);
  });

  it('renders the empty state for an unknown chatId without crashing', () => {
    render(
      <MemoryRouter initialEntries={['/chats/does-not-exist']}>
        <Routes>
          <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
        </Routes>
      </MemoryRouter>,
    );
    // The roster has not landed (`_reset()` in beforeEach), so this is the
    // loading state, not the dead end — see the "unknown chat" suite below.
    expect(screen.getByTestId('chat-main-loading')).toBeInTheDocument();
  });

  it('renders timeline and composer for a known chatId without re-render storm', () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'c1',
        hostId: 'd1',
        permissionMode: 'bypassPermissions' as const,
        name: 'one',
        folder: 'foo',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: 0,
      },
    ]);
    render(
      <MemoryRouter initialEntries={['/chats/c1']}>
        <Routes>
          <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('chat-main')).toBeInTheDocument();
    expect(screen.getByTestId('composer')).toBeInTheDocument();
  });

  it('keeps the full composer for the Manager thread (spec/06 composer policy)', () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'thread_manager',
        hostId: 'd1',
        permissionMode: 'bypassPermissions' as const,
        name: 'Manager',
        folder: 'manager',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: true,
        pinnedAt: 1,
        disabled: false,
        lastUpdated: 0,
      },
    ]);
    render(
      <MemoryRouter initialEntries={['/chats/thread_manager']}>
        <Routes>
          <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('composer')).toBeInTheDocument();
    expect(screen.queryByTestId('composer-readonly')).not.toBeInTheDocument();
  });

  it('keeps the full composer for a Manager with Auto manager off (spec/06 § Auto manager)', () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'thread_manager',
        hostId: 'd1',
        permissionMode: 'bypassPermissions' as const,
        name: 'Manager',
        folder: 'manager',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: true,
        pinnedAt: 1,
        disabled: true,
        lastUpdated: 0,
      },
    ]);
    render(
      <MemoryRouter initialEntries={['/chats/thread_manager']}>
        <Routes>
          <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('composer')).toBeInTheDocument();
    expect(screen.queryByTestId('composer-readonly')).not.toBeInTheDocument();
  });

  // G5-d1: opening a long chat lands the stream on the LATEST message (bottom),
  // not the top of history. jsdom has no layout engine, so we fake the scroll
  // geometry and assert the route drove scrollTop to scrollHeight on mount.
  it('scrolls the stream to the latest message on open (G5-d1)', async () => {
    const longTimeline: ChatEventEntry[] = Array.from({ length: 60 }, (_v, i) => ({
      seq: i,
      kind: 'message' as const,
      role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: `message number ${i}`,
      at: 0,
    }));
    seedChat('c-long', longTimeline);
    renderChat('c-long');
    const stream = screen.getByTestId('chat-stream');
    // Fake a viewport far smaller than the content (a long history).
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 12000 });
    Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 780 });
    // A new message arriving while in follow mode (fresh open) pins to bottom.
    useChatStore.setState((s) => ({
      timelines: {
        ...s.timelines,
        ['c-long']: [
          ...longTimeline,
          { seq: 60, kind: 'message', role: 'assistant', content: 'latest', at: 0 },
        ],
      },
    }));
    // The follow effect schedules scrollToBottom via rAF.
    await waitFor(() => expect(stream.scrollTop).toBe(12000));
  });

  // G5-d1 corollary: once the user scrolls UP to read history, an incoming
  // message must NOT yank the view back to the bottom (follow disengages).
  it('does not auto-scroll when the user has scrolled up to read history', async () => {
    const base: ChatEventEntry[] = Array.from({ length: 40 }, (_v, i) => ({
      seq: i,
      kind: 'message' as const,
      role: 'user' as const,
      content: `m${i}`,
      at: 0,
    }));
    seedChat('c-hist', base);
    renderChat('c-hist');
    const stream = screen.getByTestId('chat-stream');
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 12000 });
    Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 780 });
    // Let the mount-time pin (and its self-scroll guard rAF) settle first.
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    // User scrolls up to the middle of history → follow turns off.
    stream.scrollTop = 2000;
    stream.dispatchEvent(new Event('scroll'));
    // A new message arrives.
    useChatStore.setState((s) => ({
      timelines: {
        ...s.timelines,
        ['c-hist']: [
          ...base,
          { seq: 40, kind: 'message', role: 'assistant', content: 'new', at: 0 },
        ],
      },
    }));
    // Give rAF a chance; the view must STAY where the user parked it.
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(stream.scrollTop).toBe(2000);
  });

  // spec/14 § Main chat panel: sending a message re-pins to the bottom even if
  // the user had scrolled up — the sent turn + reply must be in view.
  it('scrolls to the bottom when the user sends a message, even after scrolling up', async () => {
    const base: ChatEventEntry[] = Array.from({ length: 40 }, (_v, i) => ({
      seq: i,
      kind: 'message' as const,
      role: 'user' as const,
      content: `m${i}`,
      at: 0,
    }));
    seedChat('c-send-scroll', base);
    renderChat('c-send-scroll');
    const stream = screen.getByTestId('chat-stream');
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 12000 });
    Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 780 });
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    // User scrolls up → follow off.
    stream.scrollTop = 2000;
    stream.dispatchEvent(new Event('scroll'));
    // User SENDS: an optimistic user turn (carries a `localId`) is appended.
    useChatStore.setState((s) => ({
      timelines: {
        ...s.timelines,
        ['c-send-scroll']: [
          ...base,
          { seq: 40, kind: 'message', role: 'user', content: 'hello', localId: 'L-new', at: 0 },
        ],
      },
    }));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    // Re-pinned to the bottom despite the earlier scroll-up.
    expect(stream.scrollTop).toBe(12000);
  });

  // A message sent from the phone or by voice arrives persisted (no localId), so
  // the optimistic-echo re-pin never fires. The reply after it must still pin
  // unless the user scrolled up SINCE that message.
  describe('reply pin after a remote user message', () => {
    async function setup(id: string) {
      const base: ChatEventEntry[] = Array.from({ length: 40 }, (_v, i) => ({
        seq: i,
        kind: 'message' as const,
        role: 'user' as const,
        content: `m${i}`,
        at: 0,
      }));
      seedChat(id, base);
      renderChat(id);
      const stream = screen.getByTestId('chat-stream');
      Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 12000 });
      Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 780 });
      const frames = async () => {
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        await new Promise((r) => requestAnimationFrame(() => r(null)));
      };
      await frames();
      const push = async (...extra: ChatEventEntry[]) => {
        useChatStore.setState((s) => ({
          timelines: { ...s.timelines, [id]: [...base, ...extra] },
        }));
        await frames();
      };
      return { stream, push };
    }
    const remoteUser: ChatEventEntry = {
      seq: 40,
      kind: 'message',
      role: 'user',
      content: 'from phone',
    };
    const reply: ChatEventEntry = {
      seq: 41,
      kind: 'message',
      role: 'assistant',
      content: 'done',
    };

    it('pins to the reply when follow was dropped before the phone message', async () => {
      const { stream, push } = await setup('c-remote-pin');
      stream.scrollTop = 2000;
      stream.dispatchEvent(new Event('scroll'));
      await push(remoteUser);
      expect(stream.scrollTop).toBe(2000);
      await push(remoteUser, reply);
      expect(stream.scrollTop).toBe(12000);
    });

    it('does not pin when the user scrolled up after the phone message', async () => {
      const { stream, push } = await setup('c-remote-nopin');
      await push(remoteUser);
      stream.scrollTop = 2000;
      stream.dispatchEvent(new Event('scroll'));
      await push(remoteUser, reply);
      expect(stream.scrollTop).toBe(2000);
    });
  });

  // The echo is the last entry only at the instant it is appended. Anything the
  // turn emits next — here the permission-mode marker (spec/02 § Permission
  // mode) — shares the commit, and a re-pin that only ever reads
  // `timeline[length - 1]` stops firing the moment that happens.
  it('re-pins on send even when the sent echo is not the last timeline entry', async () => {
    const base: ChatEventEntry[] = Array.from({ length: 40 }, (_v, i) => ({
      seq: i,
      kind: 'message' as const,
      role: 'user' as const,
      content: `m${i}`,
      at: 0,
    }));
    seedChat('c-send-not-last', base);
    renderChat('c-send-not-last');
    const stream = screen.getByTestId('chat-stream');
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 12000 });
    Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 780 });
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    stream.scrollTop = 2000;
    stream.dispatchEvent(new Event('scroll'));
    useChatStore.setState((s) => ({
      timelines: {
        ...s.timelines,
        ['c-send-not-last']: [
          ...base,
          { seq: 40, kind: 'message', role: 'user', content: 'hello', localId: 'L-nl', at: 0 },
          {
            seq: 41,
            kind: 'permission_mode',
            content: 'Permission mode: plan',
            permissionMode: 'plan',
            at: 0,
          },
        ],
      },
    }));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(stream.scrollTop).toBe(12000);
  });

  // spec/07 § Dictation mode: a message dictation mode sends by itself is not
  // the user asking to go to the bottom — they may be reading a reply.
  it('does not re-pin when the sent echo is a dictation-mode send', async () => {
    const base: ChatEventEntry[] = Array.from({ length: 40 }, (_v, i) => ({
      seq: i,
      kind: 'message' as const,
      role: 'user' as const,
      content: `m${i}`,
      at: 0,
    }));
    seedChat('c-send-dictated', base);
    renderChat('c-send-dictated');
    const stream = screen.getByTestId('chat-stream');
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 12000 });
    Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 780 });
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    stream.scrollTop = 2000;
    stream.dispatchEvent(new Event('scroll'));
    markDictatedSend('L-dict');
    useChatStore.setState((s) => ({
      timelines: {
        ...s.timelines,
        ['c-send-dictated']: [
          ...base,
          { seq: 40, kind: 'message', role: 'user', content: 'hello', localId: 'L-dict', at: 0 },
        ],
      },
    }));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(stream.scrollTop).toBe(2000);
  });

  // Searching backwards for the newest still-pending echo must not re-yank the
  // stream when a NEWER echo reconciles away and an older unacked one becomes
  // the newest again — that turn was sent long ago and has already been
  // scrolled to.
  it('does not re-yank when a newer echo reconciles and an older pending one resurfaces', async () => {
    const base: ChatEventEntry[] = [
      { seq: 0, kind: 'message', role: 'user', content: 'first', localId: 'L-a' },
      { seq: 1, kind: 'message', role: 'user', content: 'second', localId: 'L-b' },
    ];
    seedChat('c-send-two', base);
    renderChat('c-send-two');
    const stream = screen.getByTestId('chat-stream');
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 12000 });
    Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 780 });
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    // The user goes back to read history → follow off.
    stream.scrollTop = 2000;
    stream.dispatchEvent(new Event('scroll'));
    // The SECOND send's persisted copy lands and clears its localId, making the
    // first send's still-pending echo the newest one carrying a localId again.
    useChatStore.setState((s) => ({
      timelines: {
        ...s.timelines,
        ['c-send-two']: [
          base[0]!,
          { seq: 9, kind: 'message', role: 'user', content: 'second', at: 0 },
        ],
      },
    }));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(stream.scrollTop).toBe(2000);
  });

  it('ignores a scroll event that echoes our own programmatic scroll (self-scroll guard)', async () => {
    const base: ChatEventEntry[] = [{ seq: 0, kind: 'message', role: 'user', content: 'hi' }];
    seedChat('c-self-scroll', base);
    renderChat('c-self-scroll');
    const stream = screen.getByTestId('chat-stream');
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 12000 });
    Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 780 });
    // A message arrives while following: the component scrolls to 12000.
    useChatStore.setState((s) => ({
      timelines: {
        ...s.timelines,
        ['c-self-scroll']: [
          ...base,
          { seq: 1, kind: 'message', role: 'assistant', content: 'x', at: 0 },
        ],
      },
    }));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(stream.scrollTop).toBe(12000);
    // Fire a scroll event IMMEDIATELY that echoes exactly what we just set
    // scrollTop to — this must be ignored: it must NOT be misread as the user
    // scrolling away and disengaging follow mode.
    stream.dispatchEvent(new Event('scroll'));
    // Proof the echo was ignored (not proof by inspecting an internal ref):
    // follow mode is still engaged, so further growth keeps auto-scrolling.
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 15000 });
    useChatStore.setState((s) => ({
      timelines: {
        ...s.timelines,
        ['c-self-scroll']: [
          ...s.timelines['c-self-scroll']!,
          { seq: 2, kind: 'message', role: 'assistant', content: 'y', at: 0 },
        ],
      },
    }));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(stream.scrollTop).toBe(15000);
  });

  // Todoist: "when sending a message, does not reliably scroll all the way
  // to the bottom, still have to scroll down a bit further". Root cause: the
  // self-scroll guard used to clear itself on a fixed one-frame timer, on the
  // ASSUMPTION that the browser's own 'scroll' event for our assignment
  // always arrives before that timer fires. When it arrives late instead
  // (main thread busy right after a send — uploading-indicator layout,
  // markdown/tool-block measurement, etc.) the guard has already reopened,
  // so the late echo gets misread as the user scrolling away, permanently
  // disengaging follow mode even though the user never touched the scroll
  // position themselves — leaving the transcript short of the true bottom
  // until they scroll manually. The fix compares the event's scrollTop
  // against the exact value we last set (value-based), which holds
  // regardless of how many frames the browser takes to dispatch the echo.
  it('does not disengage follow mode when our own scroll echo is dispatched several frames late', async () => {
    const base: ChatEventEntry[] = [{ seq: 0, kind: 'message', role: 'user', content: 'hi' }];
    seedChat('c-late-echo', base);
    renderChat('c-late-echo');
    const stream = screen.getByTestId('chat-stream');
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 9000 });
    Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 780 });

    // A message arrives while following: the component scrolls to 9000.
    useChatStore.setState((s) => ({
      timelines: {
        ...s.timelines,
        ['c-late-echo']: [
          ...base,
          { seq: 1, kind: 'message', role: 'assistant', content: 'x', at: 0 },
        ],
      },
    }));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(stream.scrollTop).toBe(9000);

    // Let several more frames pass — long enough that a fixed one-frame
    // timing guard would already have reopened — before the browser's
    // 'scroll' event for that assignment actually arrives. Meanwhile more
    // content has arrived below the fold (scrollHeight grew) but nothing has
    // moved scrollTop yet, so this late echo still reports 9000.
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 12000 });
    stream.dispatchEvent(new Event('scroll'));

    // Follow mode must still be engaged: the next timeline change re-pins to
    // the new bottom instead of leaving the view stranded at 9000.
    useChatStore.setState((s) => ({
      timelines: {
        ...s.timelines,
        ['c-late-echo']: [
          ...s.timelines['c-late-echo']!,
          { seq: 2, kind: 'message', role: 'assistant', content: 'y', at: 0 },
        ],
      },
    }));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(stream.scrollTop).toBe(12000);
  });

  // Todoist: "when a response is streaming in and you try and scroll up to see
  // what's already loaded it's very juttery because you're fighting it trying
  // to pull down ... once you start to scroll up it should cancel scrolling to
  // the bottom". Two independent things made an upward scroll loseable, and
  // both are covered below.
  //
  // 1. The user's wheel delta and a re-pin can land in the same frame. The pin
  //    puts scrollTop back at the bottom and records it as OUR value, so the
  //    single scroll event the browser then dispatches echoes the pin exactly
  //    and is (correctly) swallowed by the self-scroll guard — the user's
  //    scroll is never seen at all. Intent has to be read from the INPUT, which
  //    nothing can race.
  describe('cancelling follow mode the instant the user scrolls up (spec/14 § Main chat panel)', () => {
    function seedStreamingChat(chatId: string): HTMLElement {
      seedChat(chatId, [{ seq: 0, kind: 'message', role: 'user', content: 'hi' }]);
      renderChat(chatId);
      const stream = screen.getByTestId('chat-stream');
      Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 12000 });
      Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 780 });
      return stream;
    }

    /** One more streaming chunk: the transcript grows and the bottom moves. */
    async function streamMore(chatId: string, seq: number, height: number): Promise<void> {
      Object.defineProperty(screen.getByTestId('chat-stream'), 'scrollHeight', {
        configurable: true,
        value: height,
      });
      useChatStore.setState((s) => ({
        timelines: {
          ...s.timelines,
          [chatId]: [
            ...s.timelines[chatId]!,
            { seq, kind: 'message', role: 'assistant', content: `chunk ${seq}`, at: 0 },
          ],
        },
      }));
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    }

    it('a wheel up stops the auto-scroll even before the browser reports the new position', async () => {
      const stream = seedStreamingChat('c-wheel-up');
      await streamMore('c-wheel-up', 1, 12000);
      expect(stream.scrollTop).toBe(12000);

      // The user spins the wheel up. No 'scroll' event yet — this is the frame
      // in which the re-pin would otherwise swallow the whole gesture.
      stream.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -120 }));

      // The stream keeps growing. It must NOT pull the view down with it.
      await streamMore('c-wheel-up', 2, 15000);
      expect(stream.scrollTop).toBe(12000);
    });

    it('a wheel DOWN leaves follow mode alone', async () => {
      const stream = seedStreamingChat('c-wheel-down');
      await streamMore('c-wheel-down', 1, 12000);
      stream.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 120 }));
      await streamMore('c-wheel-down', 2, 15000);
      expect(stream.scrollTop).toBe(15000);
    });

    it('a scroll-up key stops the auto-scroll', async () => {
      const stream = seedStreamingChat('c-key-up');
      await streamMore('c-key-up', 1, 12000);
      stream.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'PageUp' }));
      await streamMore('c-key-up', 2, 15000);
      expect(stream.scrollTop).toBe(12000);
    });

    // 2. The position test alone can't see a scroll up mid-stream: the content
    //    is growing under the user, so the first notch of a deliberate scroll
    //    up is still inside the 50px at-bottom band. A scroll event whose
    //    scrollTop moved UP is a user scroll wherever it lands — we only ever
    //    scroll DOWN, to the bottom.
    it('a scroll that moved UP disengages follow even while still within the at-bottom band', async () => {
      const stream = seedStreamingChat('c-small-scroll-up');
      await streamMore('c-small-scroll-up', 1, 12000);
      expect(stream.scrollTop).toBe(12000);

      // 20px up — comfortably inside the 50px "at bottom" slop.
      stream.scrollTop = 11980;
      stream.dispatchEvent(new Event('scroll'));

      await streamMore('c-small-scroll-up', 2, 15000);
      expect(stream.scrollTop).toBe(11980);
    });

    it('scrolling back down to the bottom re-engages follow', async () => {
      const stream = seedStreamingChat('c-scroll-back-down');
      await streamMore('c-scroll-back-down', 1, 12000);
      stream.scrollTop = 4000;
      stream.dispatchEvent(new Event('scroll'));
      await streamMore('c-scroll-back-down', 2, 15000);
      expect(stream.scrollTop).toBe(4000);

      // Back to the bottom under the user's own hand → following again.
      stream.scrollTop = 15000;
      stream.dispatchEvent(new Event('scroll'));
      await streamMore('c-scroll-back-down', 3, 18000);
      expect(stream.scrollTop).toBe(18000);
    });
  });

  describe('messages exchanged with other agents', () => {
    function nameChat(chatId: string, name: string): void {
      useChatStore.setState((s) => ({
        chats: { ...s.chats, [chatId]: { ...s.chats['c-agents']!, chatId, name } },
      }));
    }
    // The chat under test, or a stand-in page for any other chat a link opens.
    function ChatOrOther() {
      const { chatId } = useParams();
      return chatId === 'c-agents' ? (
        <ChatRoute ws={null} />
      ) : (
        <div data-testid="other-chat-page" />
      );
    }
    function renderWithChatPage(chatId: string) {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      return render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={[`/chats/${chatId}`]}>
            <Routes>
              <Route path="/chats/:chatId" element={<ChatOrOther />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    }

    it('groups one message sent to several chats into a single card naming each', () => {
      const call = (seq: number, id: string, chatId: string) => ({
        seq,
        kind: 'tool_call' as const,
        tool: 'mcp__patch__patch_send_to',
        callId: id,
        toolArgs: { chatId, message: 'Run the batch' },
        at: seq,
      });
      const result = (seq: number, id: string) => ({
        seq,
        kind: 'tool_result' as const,
        callId: id,
        tool: 'mcp__patch__patch_send_to',
        toolResult: { ok: true, queued: true },
        at: seq,
      });
      seedChat('c-agents', [
        call(1, 'k1', 'c-a'),
        call(2, 'k2', 'c-b'),
        call(3, 'k3', 'c-c'),
        result(4, 'k1'),
        result(5, 'k2'),
        result(6, 'k3'),
      ]);
      nameChat('c-a', 'Batch A');
      nameChat('c-b', 'Batch B');
      nameChat('c-c', 'Batch C');
      renderWithChatPage('c-agents');
      const cards = screen.getAllByTestId('agent-msg-sent');
      expect(cards).toHaveLength(1);
      expect(cards[0]!.textContent).toContain('Sent to 3 agents:');
      for (const n of ['Batch A', 'Batch B', 'Batch C']) expect(cards[0]!.textContent).toContain(n);
    });

    it('names a patch_agent child on its "Sent to" card by its label, not its id', () => {
      seedChat('c-agents', [
        {
          seq: 1,
          kind: 'tool_call',
          tool: 'mcp__patch__patch_send_to',
          callId: 'k1',
          toolArgs: { chatId: '01CHILDULID', message: 'Carry on' },
        },
        {
          seq: 2,
          kind: 'tool_result',
          callId: 'k1',
          tool: 'mcp__patch__patch_send_to',
          toolResult: { ok: true, queued: true },
        },
      ]);
      useChatStore.setState((st) => ({
        running: {
          ...st.running,
          'c-agents': {
            items: [
              {
                kind: 'agent',
                id: '01CHILDULID',
                label: 'Wave 1 design: foundations',
                status: 'running',
                startedAt: 0,
                canStop: true,
              },
            ],
          },
        },
      }));
      renderWithChatPage('c-agents');
      const card = screen.getByTestId('agent-msg-sent');
      expect(card.textContent).toContain('Wave 1 design: foundations');
      expect(card.textContent).not.toContain('01CHILDULID');
    });

    it('draws a patch_send_to as one "Sent to" card that opens the target chat', () => {
      seedChat('c-agents', [
        {
          seq: 1,
          kind: 'tool_call',
          tool: 'mcp__patch__patch_send_to',
          callId: 'k1',
          toolArgs: { chatId: 'c-target', message: 'Please **rebase** onto main' },
        },
        {
          seq: 2,
          kind: 'tool_result',
          callId: 'k1',
          tool: 'mcp__patch__patch_send_to',
          toolResult: { ok: true, queued: true },
        },
      ]);
      nameChat('c-target', 'Release notes');
      renderWithChatPage('c-agents');
      const card = screen.getByTestId('agent-msg-sent');
      expect(card.textContent).toContain('Sent to');
      expect(card.textContent).toContain('Release notes');
      expect(card.querySelector('strong')?.textContent).toBe('rebase');
      // One card: no tool row, no run, no separate result row.
      expect(screen.queryByTestId('tool-call')).toBeNull();
      expect(screen.queryByTestId('tool-group')).toBeNull();
      expect(screen.queryByTestId('tool-result')).toBeNull();
      expect(document.body.textContent).not.toContain('patch send to');
      fireEvent.click(screen.getByTestId('agent-msg-link'));
      expect(screen.getByTestId('other-chat-page')).toBeInTheDocument();
    });

    it('names a chat the roster leaves out by asking the server', async () => {
      vi.mocked(api.getChat).mockResolvedValueOnce({
        chatId: 'c-arch',
        name: 'Old archived chat',
      } as never);
      seedChat('c-agents', [
        {
          seq: 1,
          kind: 'tool_call',
          tool: 'mcp__patch__patch_send_to',
          callId: 'k1',
          toolArgs: { chatId: 'c-arch', message: 'hello' },
        },
      ]);
      renderWithChatPage('c-agents');
      await waitFor(() =>
        expect(screen.getByTestId('agent-msg-sent').textContent).toContain('Old archived chat'),
      );
      expect(screen.getByTestId('agent-msg-sent').textContent).not.toContain('another chat');
    });

    it('says when a send was refused', () => {
      vi.mocked(api.getChat).mockRejectedValueOnce(new ApiError(404, 'chat not found', null));
      seedChat('c-agents', [
        {
          seq: 1,
          kind: 'tool_call',
          tool: 'mcp__patch__patch_send_to',
          callId: 'k1',
          toolArgs: { chatId: 'c-gone', message: 'hello' },
        },
        {
          seq: 2,
          kind: 'tool_result',
          callId: 'k1',
          tool: 'mcp__patch__patch_send_to',
          toolResult: 'chat not found',
          toolIsError: true,
        },
      ]);
      renderWithChatPage('c-agents');
      expect(screen.getByTestId('agent-msg-sent').textContent).toContain('c-gone');
      expect(screen.getByTestId('agent-msg-status').textContent).toBe('Not sent');
    });

    it('draws a reply another chat sent here as a "From" card that opens it', () => {
      seedChat('c-agents', [
        {
          seq: 1,
          kind: 'message',
          role: 'user',
          origin: 'machine',
          content: '[from Old name; chat c-sender] Rebased, tests green.',
        },
      ]);
      renderWithChatPage('c-agents');
      const card = screen.getByTestId('agent-msg-from');
      // The name it carried when the chat is not known here...
      expect(card.textContent).toContain('Old name');
      expect(card.textContent).toContain('Rebased, tests green.');
      expect(card.textContent).not.toContain('[from');
      expect(card.getAttribute('data-chat-id')).toBe('c-sender');
      cleanup();
      // ...and its current name when it is.
      nameChat('c-sender', 'Release notes');
      renderWithChatPage('c-agents');
      expect(screen.getByTestId('agent-msg-from').textContent).toContain('Release notes');
      fireEvent.click(screen.getByTestId('agent-msg-link'));
      expect(screen.getByTestId('other-chat-page')).toBeInTheDocument();
    });

    it('draws another chat\'s answer to a call as a formatted "From" card that opens it', () => {
      seedChat('c-agents', [
        {
          seq: 1,
          kind: 'message',
          role: 'system',
          content: '[call] [reply from Angle grinder; chat c-grinder] **Wear** goggles.',
        },
        {
          seq: 2,
          kind: 'message',
          role: 'system',
          content: '[call] [failed from Garden; chat c-garden] The turn failed.',
        },
        {
          seq: 3,
          kind: 'message',
          role: 'system',
          content: '[call] <- "Old line": Plain **bold**.',
        },
      ]);
      renderWithChatPage('c-agents');
      const cards = screen.getAllByTestId('call-reply');
      expect(cards).toHaveLength(3);
      expect(cards[0]!.getAttribute('data-chat-id')).toBe('c-grinder');
      expect(cards[0]!.textContent).toContain('Angle grinder');
      expect(cards[0]!.querySelector('strong')?.textContent).toBe('Wear');
      expect(cards[0]!.textContent).not.toContain('**');
      expect(cards[1]!.textContent).toContain('Failed');
      expect(cards[2]!.textContent).toContain('Old line');
      expect(cards[2]!.getAttribute('data-chat-id')).toBeNull();
      expect(screen.queryByTestId('call-summary')).not.toBeInTheDocument();
    });

    it('draws a side thread\'s send-back as a "From" card', () => {
      seedChat('c-agents', [
        {
          seq: 1,
          kind: 'message',
          role: 'system',
          content: 'From Spike: The cache is the problem.',
          branchSendBack: { fromBranchId: 'b1', fromBranchName: 'Spike' },
        },
      ]);
      renderWithChatPage('c-agents');
      const card = screen.getByTestId('branch-send-back');
      expect(card.textContent).toContain('From');
      expect(card.textContent).toContain('Spike');
      expect(card.textContent).toContain('The cache is the problem.');
      expect(card.textContent).not.toContain('Spike:');
    });
  });

  it('renders a tool call collapsed by default and expands to full args (spec/14)', () => {
    seedChat('c-tool', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'Bash',
        toolArgs: {
          command: 'ls -la /secret/path',
          description: 'List the release files',
          timeout: 120000,
        },
      },
    ]);
    renderChat('c-tool');
    const tc = screen.getByTestId('tool-call');
    // Collapsed: the summary says what the call is DOING (spec/14 — the call's
    // own description where it has one), not a bare "Bash".
    expect(tc.getAttribute('data-open')).toBe('false');
    expect(screen.queryByTestId('tool-call-detail')).not.toBeInTheDocument();
    expect(tc.textContent).toContain('List the release files');
    // Everything the summary didn't name still waits for the expansion.
    expect(tc.textContent).not.toContain('/secret/path');
    expect(tc.textContent).not.toContain('120000');
    // Expand → full args appear.
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    expect(screen.getByTestId('tool-call-detail').textContent).toContain('/secret/path');
  });

  // A single call outside a run reads the same way a call inside one does —
  // the derivation is shared, so the row can't drift back to name-only.
  it('an ungrouped tool call with no description names what it acted on (spec/14)', () => {
    seedChat('c-tool-target', [
      { seq: 1, kind: 'tool_call', tool: 'Read', toolArgs: { file_path: 'src/poll.ts' } },
    ]);
    renderChat('c-tool-target');
    expect(screen.getByTestId('tool-call').textContent).toContain('Read poll.ts');
  });

  it('an ungrouped tool call with nothing nameable still reads as plain language (spec/14)', () => {
    seedChat('c-tool-bare', [
      { seq: 1, kind: 'tool_call', tool: 'TodoWrite', toolArgs: { todos: [] } },
    ]);
    renderChat('c-tool-bare');
    expect(screen.getByTestId('tool-call').textContent).toContain('Updated the todo list');
  });

  // The expanded detail formats args as key/value fields (ToolFields), not a
  // raw JSON blob — no braces/quotes-as-punctuation, one row per field.
  it('formats expanded tool-call args as key/value rows, not raw JSON', () => {
    seedChat('c-tool-fields', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'Bash',
        toolArgs: { command: 'ls -la', timeout: 5000 },
      },
    ]);
    renderChat('c-tool-fields');
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    const detail = screen.getByTestId('tool-call-detail');
    // No JSON punctuation — this used to be JSON.stringify output.
    expect(detail.textContent).not.toContain('{');
    expect(detail.textContent).not.toContain('"command"');
    // Each field renders as its own row: key, then value.
    const rows = detail.querySelectorAll('.tool-field-row');
    expect(rows).toHaveLength(2);
    expect(detail.querySelector('.tool-field-key')?.textContent).toBe('command');
    expect(detail.textContent).toContain('ls -la');
    expect(detail.textContent).toContain('5000');
  });

  // A nested object/array value recurses into its own indented field list
  // rather than falling back to a JSON blob for that one field.
  it('formats a nested object arg as its own indented field list', () => {
    seedChat('c-tool-nested', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'Fetch',
        toolArgs: { url: 'https://example.com', headers: { Authorization: 'Bearer x' } },
      },
    ]);
    renderChat('c-tool-nested');
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    const detail = screen.getByTestId('tool-call-detail');
    expect(detail.textContent).not.toContain('{');
    // Outer row for "headers", inner row for "Authorization" nested inside it.
    const outerKeys = [...detail.querySelectorAll('.tool-field-key')].map((el) => el.textContent);
    expect(outerKeys).toEqual(expect.arrayContaining(['url', 'headers', 'Authorization']));
    expect(detail.textContent).toContain('Bearer x');
    // The nested list actually sits inside the "headers" row's value cell.
    const headersValue = [...detail.querySelectorAll('.tool-field-row')]
      .find((row) => row.querySelector('.tool-field-key')?.textContent === 'headers')
      ?.querySelector('.tool-field-value');
    expect(headersValue?.querySelector('.tool-fields')).not.toBeNull();
  });

  // An Anthropic image content block in a tool result renders as an actual
  // picture, not a dumped base64 string (User: "is it trying to show an
  // image?" — spec/14 § Tool calls).
  it('renders an image content block in a tool result as a picture, not raw base64', () => {
    seedChat('c-tool-image-result', [
      {
        seq: 1,
        kind: 'tool_result',
        tool: 'Read',
        toolResult: {
          content: [
            { type: 'text', text: 'screenshot.png' },
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: 'ZmFrZS1wbmc=' },
            },
          ],
        },
      },
    ]);
    renderChat('c-tool-image-result');
    fireEvent.click(screen.getByTestId('tool-result-summary'));
    const detail = screen.getByTestId('tool-result-detail');
    // No raw base64 text dumped anywhere in the detail pane.
    expect(detail.textContent).not.toContain('ZmFrZS1wbmc=');
    const img = screen.getByTestId('tool-field-image').querySelector('img');
    expect(img?.getAttribute('src')).toBe('data:image/png;base64,ZmFrZS1wbmc=');
    // Clicking it opens the same in-app lightbox a message attachment uses.
    fireEvent.click(screen.getByTestId('tool-field-image'));
    expect(screen.getByTestId('image-lightbox')).toBeInTheDocument();
  });

  // spec/04 § History — blobs. Replay sends tool output as a REFERENCE, never
  // a body: tool output is 85-99% of a long chat's bytes and these rows draw
  // collapsed. These cover what the surface does with a reference.
  it('renders a blob-backed image from its URL, with its box reserved before it loads', () => {
    const sha = 'a'.repeat(64);
    seedChat('c-tool-image-blob', [
      {
        seq: 1,
        kind: 'tool_result',
        tool: 'Read',
        toolResult: {
          content: [
            { type: 'text', text: 'screenshot.png' },
            {
              type: 'image',
              source: {
                type: 'blob',
                $blob: sha,
                media_type: 'image/png',
                bytes: 4096,
                width: 390,
                height: 844,
              },
            },
          ],
        },
      },
    ]);
    renderChat('c-tool-image-blob');
    fireEvent.click(screen.getByTestId('tool-result-summary'));
    const img = screen.getByTestId('tool-field-image').querySelector('img');
    expect(img?.getAttribute('src')).toBe(`/api/chats/c-tool-image-blob/blob/${sha}?w=960`);
    // The real pixel size, so nothing below the picture moves when it lands.
    expect(img?.getAttribute('width')).toBe('390');
    expect(img?.getAttribute('height')).toBe('844');
    expect(img?.getAttribute('loading')).toBe('lazy');
  });

  it('offers the original image as a download from the viewer, at its stored resolution', () => {
    const sha = 'c'.repeat(64);
    seedChat('c-tool-image-download', [
      {
        seq: 1,
        kind: 'tool_result',
        tool: 'view_image',
        toolResult: {
          content: [
            {
              type: 'image',
              source: {
                type: 'blob',
                $blob: sha,
                media_type: 'image/png',
                bytes: 4096,
                width: 1200,
                height: 1500,
              },
            },
          ],
        },
      },
    ]);
    renderChat('c-tool-image-download');
    fireEvent.click(screen.getByTestId('tool-result-summary'));
    fireEvent.click(screen.getByTestId('tool-field-image'));
    const link = screen.getByTestId('lightbox-download') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe(`/api/chats/c-tool-image-download/blob/${sha}`);
    expect(link.getAttribute('download')).toBe('image.png');
    expect(link.getAttribute('aria-label')).toBe('Download original image');
  });

  it('fetches the body the moment the row is opened — no second click to read a tool result', async () => {
    const sha = 'b'.repeat(64);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ stdout: 'the whole thing' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    seedChat('c-tool-blob-body', [
      {
        seq: 1,
        kind: 'tool_result',
        tool: 'Bash',
        toolResult: { $blob: sha, bytes: 2_200_000, preview: 'the first part of it' },
      },
    ]);
    renderChat('c-tool-blob-body');
    // Collapsed: the detail pane is not mounted, so nothing is fetched for a
    // row nobody opens — which is the whole reason replay omits the bodies.
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('tool-result-summary'));
    expect(fetchMock).toHaveBeenCalledWith(`/api/chats/c-tool-blob-body/blob/${sha}`);
    // The preview and the cost are shown while it is in flight, not a blank.
    expect(screen.getByTestId('tool-blob')).toHaveTextContent('the first part of it');
    expect(screen.getByTestId('tool-blob-load')).toHaveTextContent('2.1 MB');
    await screen.findByText('the whole thing');
    vi.unstubAllGlobals();
  });

  it('says so when a blob body cannot be loaded, instead of passing the preview off as the whole result', async () => {
    const sha = 'c'.repeat(64);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 503, text: async () => 'host_offline' }),
    );
    seedChat('c-tool-blob-fail', [
      {
        seq: 1,
        kind: 'tool_result',
        tool: 'Bash',
        toolResult: { $blob: sha, bytes: 1024, preview: 'start' },
      },
    ]);
    renderChat('c-tool-blob-fail');
    fireEvent.click(screen.getByTestId('tool-result-summary'));
    fireEvent.click(screen.getByTestId('tool-blob-load'));
    const err = await screen.findByTestId('tool-blob-error');
    expect(err).toHaveTextContent('503');
    // And it offers to try again rather than silently settling for the preview.
    expect(screen.getByTestId('tool-blob-load')).toHaveTextContent('Retry');
    vi.unstubAllGlobals();
  });

  // Same image-block detection applies to a tool CALL's args, not just a
  // result's — e.g. an agent-composed image passed as input.
  it("renders an image content block in a tool call's args as a picture", () => {
    seedChat('c-tool-image-call', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'SomeTool',
        toolArgs: {
          image: {
            type: 'image',
            source: { type: 'base64', media_type: 'image/jpeg', data: 'abc123' },
          },
        },
      },
    ]);
    renderChat('c-tool-image-call');
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    const img = screen.getByTestId('tool-field-image').querySelector('img');
    expect(img?.getAttribute('src')).toBe('data:image/jpeg;base64,abc123');
  });

  // G3-1: clicking a file-edit tool-call line opens the Monaco diff editor in
  // the right rail (not an inline diff in the stream). We assert the uiStore
  // fileDiff is populated with the correct change set; the EditorRail render
  // path is covered in EditorRail.test.tsx.
  it('opens the diff editor on the right rail when a file-edit tool call is clicked (spec/14 § Diff editor)', async () => {
    useUiStore.getState().clearFileDiff();
    seedChat('c-edit', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'Edit',
        toolArgs: {
          file_path: '/private/tmp/proj/src/a.ts',
          old_string: 'const a = 1;\nconst b = 3;\n',
          new_string: 'const a = 2;\nconst b = 3;\n',
        },
      },
    ]);
    // Pin the chat to a folder so the absolute tool-call path resolves to a
    // chat-folder-relative path (the file.write contract).
    useChatStore.setState((s) => ({
      chats: { ...s.chats, ['c-edit']: { ...s.chats['c-edit']!, folder: '/private/tmp/proj' } },
    }));
    renderChat('c-edit');
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    fireEvent.click(screen.getByTestId('tool-call-open-diff'));
    await waitFor(() => expect(useUiStore.getState().fileDiff).not.toBeNull());
    const fileDiff = useUiStore.getState().fileDiff;
    expect(fileDiff?.chatId).toBe('c-edit');
    const active = fileDiff!.changeSet[fileDiff!.activeIndex];
    // Path is RELATIVE to the chat folder (G3-4: host writes inside the folder).
    expect(active?.path).toBe('src/a.ts');
    // original = the agent's recorded baseline (old_string).
    expect(active?.original).toBe('const a = 1;\nconst b = 3;\n');
    // modified = the FULL current file content on disk, NOT the edit hunk
    // (so Save commits the whole file).
    expect(active?.modified).toBe('const a = 2;\nconst b = 3;\n');
  });

  it('a failure while opening the diff editor surfaces "editor: …" rather than throwing', async () => {
    useUiStore.getState().clearFileDiff();
    // The clicked entry (Edit on a.ts) decodes entirely from the stream (no
    // fetch needed). To exercise a genuine fetch failure, the SAME turn also
    // touches a second file via a whole-file Write (`content`, no old/new
    // string) — that file's baseline comes from git HEAD, which DOES fetch.
    vi.mocked(api.getFileContentAtHead).mockRejectedValueOnce(new Error('host unreachable'));
    seedChat('c-edit-fail', [
      { seq: 0, kind: 'message', role: 'user', content: 'go' },
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'Write',
        toolArgs: { file_path: '/private/tmp/proj/src/newfile.ts', content: 'fresh content' },
      },
      {
        seq: 2,
        kind: 'tool_call',
        tool: 'Edit',
        toolArgs: { file_path: '/private/tmp/proj/src/a.ts', old_string: 'a', new_string: 'b' },
      },
    ]);
    useChatStore.setState((s) => ({
      chats: {
        ...s.chats,
        ['c-edit-fail']: { ...s.chats['c-edit-fail']!, folder: '/private/tmp/proj' },
      },
    }));
    renderChat('c-edit-fail');
    fireEvent.click(screen.getAllByTestId('tool-call-summary')[1]!);
    fireEvent.click(screen.getByTestId('tool-call-open-diff'));
    await waitFor(() => {
      expect(
        useUiStore
          .getState()
          .errors.some((e) => /editor failed: host unreachable/i.test(toastText(e))),
      ).toBe(true);
    });
    expect(useUiStore.getState().fileDiff).toBeNull();
  });

  it('renders a file-edit tool call collapsed by default, with a chevron to reveal the inline diff (spec/14 § Main chat panel — Diffs)', () => {
    seedChat('c-inline', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'Edit',
        toolArgs: {
          file_path: 'note.txt',
          old_string: 'hello world\n',
          new_string: 'hello patch\n',
        },
      },
    ]);
    renderChat('c-inline');
    // Collapsed by default: no diff, same as every other tool call.
    expect(screen.queryByTestId('inline-diff')).toBeNull();
    const toggle = screen.getByTestId('tool-call-summary');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const diff = screen.getByTestId('inline-diff');
    expect(diff.getAttribute('data-path')).toBe('note.txt');
    const del = screen.getByTestId('diff-del-line');
    const add = screen.getByTestId('diff-add-line');
    expect(del.textContent).toContain('hello world');
    expect(add.textContent).toContain('hello patch');
    expect(del.classList.contains('diff-del')).toBe(true);
    expect(add.classList.contains('diff-add')).toBe(true);
    // Read-only preview: no inputs/buttons inside the inline diff itself.
    expect(diff.querySelector('input,textarea,button')).toBeNull();

    // Collapses again on a second click.
    fireEvent.click(toggle);
    expect(screen.queryByTestId('inline-diff')).toBeNull();
  });

  // Transcript redesign (spec/14 ## Main chat panel — two-sided conversation).
  // The USER / ASSISTANT caps labels are gone; user and assistant messages
  // render with distinct treatment, and the content sits in a capped, centred
  // reading column.
  it('renders a two-sided transcript with NO USER/ASSISTANT caps labels', () => {
    seedChat('c-two-sided', [
      { seq: 0, kind: 'message', role: 'user', content: 'hello there' },
      { seq: 1, kind: 'message', role: 'assistant', content: 'hi, how can I help?' },
    ]);
    const { container } = renderChat('c-two-sided');

    // The old caps-label element is gone entirely — nothing renders the literal
    // "user"/"assistant" role text as a label.
    expect(container.querySelector('.role')).toBeNull();

    // User and assistant messages carry their distinct role classes so they can
    // be styled as two sides (tinted bubble right vs flowing text left).
    const msgs = screen.getAllByTestId('msg');
    expect(msgs).toHaveLength(2);
    expect(msgs[0]?.classList.contains('msg-user')).toBe(true);
    expect(msgs[1]?.classList.contains('msg-assistant')).toBe(true);

    // The readable-measure container wraps the transcript content.
    expect(container.querySelector('.chat-stream-content')).not.toBeNull();
  });

  // G2-d1: a user message containing internal [[…]] control markers must NOT
  // render the raw token as visible text in the bubble.
  it('does not leak [[edit]] / [[permission]] control tokens into a user bubble (G2-d1)', () => {
    seedChat('c-tokens', [
      { seq: 0, kind: 'message', role: 'user', content: 'please [[edit]] the file' },
      { seq: 1, kind: 'message', role: 'user', content: 'now [[permission]] please' },
    ]);
    renderChat('c-tokens');
    const bubbles = screen.getAllByTestId('msg-content');
    const text = bubbles.map((b) => b.textContent ?? '').join('\n');
    expect(text).not.toContain('[[edit]]');
    expect(text).not.toContain('[[permission]]');
    expect(text).not.toMatch(/\[\[[a-z]/i);
    // The surrounding human-readable text survives.
    expect(text).toContain('please the file');
    expect(text).toContain('now please');
  });

  // G2-d3/d4: a permission is shown by BOTH the inline card and the right-rail
  // DiffPanel; resolving the inline card must clear the right-rail pending diff
  // so there is no stale, still-actionable Approve/Deny (and no Monaco editor
  // left to dispose on click).
  it('clears the right-rail pending diff when the inline permission card is resolved (G2-d3/d4)', () => {
    seedChat('c-perm-diff', [
      {
        seq: 1,
        kind: 'permission',
        tool: 'Edit',
        requestId: 'req-diff',
        permissionDescription: 'edit src/layout.ts',
      },
    ]);
    // Mirror the ws.ts path that also populates the file tab's diff for the
    // same request.
    useUiStore.getState().setPendingDiff({
      requestId: 'req-diff',
      chatId: 'c-perm-diff',
      tool: 'Edit',
      filePath: 'src/layout.ts',
      original: 'const a = 1;',
      modified: 'const a = 2;',
    });
    expect(useUiStore.getState().pendingDiffByChat['c-perm-diff']).not.toBeUndefined();
    const ws = { send() {}, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws'];
    renderChat('c-perm-diff', ws);
    clickApprove();
    // Inline card resolved AND the file tab's diff cleared (no orphaned control).
    expect(screen.getByTestId('permission').getAttribute('data-resolved')).toBe('approve');
    expect(useUiStore.getState().pendingDiffByChat['c-perm-diff']).toBeUndefined();
  });

  it('renders a permission card with 1/3 affordances that resolve (spec/14)', () => {
    seedChat('c-perm', [
      {
        seq: 1,
        kind: 'permission',
        tool: 'Edit',
        requestId: 'req-1',
        permissionDescription: 'edit src/a.ts',
      },
    ]);
    const ws = { send() {}, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws'];
    renderChat('c-perm', ws);
    const card = screen.getByTestId('permission');
    const labels = Array.from(card.querySelectorAll('button')).map((b) => b.textContent);
    expect(labels.join(' ')).toContain('1');
    expect(labels.join(' ')).toContain('3');
    // Approve (1) resolves the prompt optimistically.
    clickApprove();
    expect(screen.getByTestId('permission').getAttribute('data-resolved')).toBe('approve');
  });

  // spec/02 § Permission mode — while the SDK is mid Plan-Mode (the agent's
  // own `EnterPlanMode`, not a user choice), the permission card grows a 4th,
  // right-aligned escape hatch: approve this one AND drop the chat back to
  // bypass for what comes after, in one click.
  it('shows an "Approve & resume bypass" escape hatch only while the chat reads plan mode', () => {
    const send = vi.fn();
    useChatStore.getState().hydrate([
      {
        chatId: 'c-perm-plan',
        hostId: 'd1',
        permissionMode: 'plan' as const,
        name: 'c-perm-plan',
        folder: 'foo',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: 0,
      },
    ]);
    useChatStore.setState((s) => ({
      timelines: {
        ...s.timelines,
        'c-perm-plan': [
          {
            seq: 1,
            kind: 'permission',
            tool: 'Bash',
            requestId: 'req-plan-1',
            permissionDescription: 'git rev-parse --show-toplevel',
            at: 0,
          },
        ],
      },
    }));
    const ws = { send, requestHistory() {} } as unknown as Parameters<typeof ChatRoute>[0]['ws'];
    // The escape hatch sends over `getActiveWs()` (same pattern as the
    // Composer's mode dropdown), which in production is the same connection
    // as the `ws` prop (`AppShell.tsx` wires both to one instance) — mirror
    // that here rather than only passing `ws` as a prop.
    setActiveWs(ws);
    renderChat('c-perm-plan', ws);
    const card = screen.getByTestId('permission');
    const labels = Array.from(card.querySelectorAll('button')).map((b) => b.textContent);
    expect(labels).toEqual([
      'Approve 1',
      'Yes, allow all Bash during this session 2',
      'Deny 3',
      'Approve & resume bypass 5',
    ]);

    fireEvent.click(screen.getByTestId('permission-approve-resume-bypass'));
    expect(card.getAttribute('data-resolved')).toBe('approve');
    expect(send.mock.calls.map(([f]) => f).filter((f) => !f.type.startsWith('meeting.'))).toEqual([
      {
        type: 'chat.permission_response',
        chatId: 'c-perm-plan',
        requestId: 'req-plan-1',
        approve: true,
      },
      { type: 'chat.settings', chatId: 'c-perm-plan', permissionMode: 'bypassPermissions' },
    ]);
  });

  // Todoist: "what does approve all actually do in patch, need to be
  // clearer" → on a lone approval the sweep is indistinguishable from Approve,
  // and its old name read like a mode. It is not drawn at all here.
  it('hides the approve-all sweep while only one request is outstanding (spec/14)', () => {
    seedChat(
      'c-perm-one',
      [
        {
          seq: 1,
          kind: 'permission',
          tool: 'Edit',
          requestId: 'req-only',
          permissionDescription: 'edit src/a.ts',
        },
      ],
      { permissionMode: 'default' },
    );
    renderChat('c-perm-one');
    expect(screen.queryByTestId('permission-approve-all')).toBeNull();
    const labels = Array.from(screen.getByTestId('permission').querySelectorAll('button')).map(
      (b) => b.textContent,
    );
    expect(labels).toEqual(['Approve 1', 'Yes, allow all Edit during this session 2', 'Deny 3']);
  });

  it('omits "allow all <tool> during this session" under bypass, where a card is only a safety check', () => {
    seedChat('c-perm-bypass', [{ seq: 1, kind: 'permission', tool: 'Bash', requestId: 'req-bp' }]);
    renderChat('c-perm-bypass');
    expect(screen.queryByTestId('permission-approve-session')).toBeNull();
    const labels = Array.from(screen.getByTestId('permission').querySelectorAll('button')).map(
      (b) => b.textContent,
    );
    expect(labels).toEqual(['Approve 1', 'Deny 3']);
  });

  it('labels the computer-use ask Approve / Always allow / Deny', () => {
    seedChat('c-perm-cu', [
      { seq: 1, kind: 'permission', tool: 'Computer use', requestId: 'req-cu' },
    ]);
    renderChat('c-perm-cu');
    const labels = Array.from(screen.getByTestId('permission').querySelectorAll('button')).map(
      (b) => b.textContent,
    );
    expect(labels).toEqual(['Approve 1', 'Always allow 2', 'Deny 3']);
  });

  it('offers "Yes, allow all <tool> during this session" and sends approve_with_session_allow', () => {
    seedChat(
      'c-perm-sess',
      [
        {
          seq: 1,
          kind: 'permission',
          tool: 'Edit',
          requestId: 'req-sess',
          permissionDescription: 'edit src/a.ts',
        },
      ],
      { permissionMode: 'default' },
    );
    const send = vi.fn();
    const ws = { send, requestHistory() {} } as unknown as Parameters<typeof ChatRoute>[0]['ws'];
    renderChat('c-perm-sess', ws);
    fireEvent.click(screen.getByTestId('permission-approve-session'));
    expect(screen.getByTestId('permission').getAttribute('data-resolved')).toBe('approve');
    expect(send).toHaveBeenCalledWith({
      type: 'chat.permission_response',
      chatId: 'c-perm-sess',
      requestId: 'req-sess',
      approve: true,
      decision: 'approve_with_session_allow',
    });
  });

  it('offers "Approve all outstanding" on every card once two requests are outstanding, and sweeps both (spec/14)', () => {
    const send = vi.fn();
    seedChat('c-perm-two', [
      { seq: 1, kind: 'permission', tool: 'Edit', requestId: 'req-a' },
      { seq: 2, kind: 'permission', tool: 'Bash', requestId: 'req-b' },
    ]);
    renderChat('c-perm-two', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    const sweeps = screen.getAllByTestId('permission-approve-all');
    expect(sweeps).toHaveLength(2);
    expect(sweeps[0]!.textContent).toBe('Approve all outstanding 4');

    fireEvent.click(sweeps[0]!);
    expect(screen.getAllByTestId('permission').map((c) => c.getAttribute('data-resolved'))).toEqual(
      ['approve', 'approve'],
    );
    expect(send.mock.calls.map(([f]) => f)).toEqual([
      { type: 'chat.permission_response', chatId: 'c-perm-two', requestId: 'req-a', approve: true },
      { type: 'chat.permission_response', chatId: 'c-perm-two', requestId: 'req-b', approve: true },
    ]);
  });

  it('drops the sweep again once resolving leaves a single request outstanding (spec/14)', () => {
    seedChat('c-perm-two-then-one', [
      { seq: 1, kind: 'permission', tool: 'Edit', requestId: 'req-c' },
      { seq: 2, kind: 'permission', tool: 'Bash', requestId: 'req-d' },
    ]);
    renderChat('c-perm-two-then-one', {
      send: vi.fn(),
      requestHistory() {},
    } as unknown as Parameters<typeof ChatRoute>[0]['ws']);
    expect(screen.getAllByTestId('permission-approve-all')).toHaveLength(2);
    // Answer one on its own: a resolved request is no longer outstanding, so
    // the remaining card is back to a plain Approve / Deny.
    clickApprove(screen.getAllByTestId('permission')[0]!);
    expect(screen.queryByTestId('permission-approve-all')).toBeNull();
  });

  it('auto-focuses the permission card so 1/2/3 chords fire without a click (spec/14 § Keyboard shortcuts, "Permission shown")', async () => {
    seedChat('c-perm-focus', [
      {
        seq: 1,
        kind: 'permission',
        tool: 'Edit',
        requestId: 'req-focus',
        permissionDescription: 'edit src/a.ts',
      },
    ]);
    const ws = { send() {}, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws'];
    renderChat('c-perm-focus', ws);
    const card = screen.getByTestId('permission');
    // The card grabs focus on mount so the documented shortcuts work immediately.
    await waitFor(() => expect(document.activeElement).toBe(card));
  });

  it('resolves a permission via the 1 (approve) keyboard chord on the focused card (spec/14)', () => {
    seedChat('c-perm-key-approve', [
      {
        seq: 1,
        kind: 'permission',
        tool: 'Edit',
        requestId: 'req-key-a',
        permissionDescription: 'edit src/a.ts',
      },
    ]);
    const ws = { send() {}, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws'];
    renderChat('c-perm-key-approve', ws);
    const card = screen.getByTestId('permission');
    fireEvent.keyDown(card, { key: '1' });
    expect(screen.getByTestId('permission').getAttribute('data-resolved')).toBe('approve');
  });

  it('resolves a permission via the 3 (deny) keyboard chord on the focused card (spec/14)', () => {
    seedChat('c-perm-key-deny', [
      {
        seq: 1,
        kind: 'permission',
        tool: 'Edit',
        requestId: 'req-key-d',
        permissionDescription: 'edit src/a.ts',
      },
    ]);
    const ws = { send() {}, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws'];
    renderChat('c-perm-key-deny', ws);
    const card = screen.getByTestId('permission');
    fireEvent.keyDown(card, { key: '3' });
    // 3 opens the reason box; the deny itself is the confirm.
    fireEvent.click(screen.getByTestId('permission-deny-confirm'));
    expect(screen.getByTestId('permission').getAttribute('data-resolved')).toBe('deny');
  });

  it('resolves a permission via the 2 (allow for session) keyboard chord on the focused card', () => {
    seedChat(
      'c-perm-key-2',
      [
        {
          seq: 1,
          kind: 'permission',
          tool: 'Edit',
          requestId: 'req-key-2',
          permissionDescription: 'edit src/a.ts',
        },
      ],
      { permissionMode: 'default' },
    );
    const send = vi.fn();
    renderChat('c-perm-key-2', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    const card = screen.getByTestId('permission');
    fireEvent.keyDown(card, { key: '2' });
    expect(screen.getByTestId('permission').getAttribute('data-resolved')).toBe('approve');
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'req-key-2', decision: 'approve_with_session_allow' }),
    );
  });

  it('resolves every outstanding request via the 4 (approve-all) keyboard chord', () => {
    const send = vi.fn();
    seedChat('c-perm-key-4', [
      { seq: 1, kind: 'permission', tool: 'Edit', requestId: 'req-k4a' },
      { seq: 2, kind: 'permission', tool: 'Bash', requestId: 'req-k4b' },
    ]);
    renderChat('c-perm-key-4', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    fireEvent.keyDown(screen.getAllByTestId('permission')[0]!, { key: '4' });
    expect(screen.getAllByTestId('permission').map((c) => c.getAttribute('data-resolved'))).toEqual(
      ['approve', 'approve'],
    );
  });

  it('ignores keyboard chords once the permission is already resolved, or has no requestId', () => {
    seedChat('c-perm-resolved-key', [
      {
        seq: 1,
        kind: 'permission',
        tool: 'Edit',
        requestId: 'req-resolved',
        permissionDescription: 'edit src/a.ts',
        permissionResolved: 'approve',
      },
    ]);
    const ws = { send: vi.fn(), requestHistory: vi.fn() } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws'];
    renderChat('c-perm-resolved-key', ws);
    const card = screen.getByTestId('permission');
    fireEvent.keyDown(card, { key: '1' });
    // Still approve (unchanged) — no re-send, no crash.
    expect(screen.getByTestId('permission').getAttribute('data-resolved')).toBe('approve');
    expect((ws as unknown as { send: ReturnType<typeof vi.fn> }).send).not.toHaveBeenCalled();
  });

  it('resolves a permission via the single Approve button (not approve-all)', () => {
    const send = vi.fn();
    seedChat('c-perm-single-approve', [
      { seq: 1, kind: 'permission', tool: 'Edit', requestId: 'req-sa' },
    ]);
    renderChat('c-perm-single-approve', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    const [approveBtn] = screen.getByTestId('permission').querySelectorAll('button');
    fireEvent.click(approveBtn!);
    expect(screen.getByTestId('permission').getAttribute('data-resolved')).toBe('approve');
    expect(send).toHaveBeenCalledWith({
      type: 'chat.permission_response',
      chatId: 'c-perm-single-approve',
      requestId: 'req-sa',
      approve: true,
    });
  });

  it('resolves a permission via the single Deny button', () => {
    const send = vi.fn();
    seedChat('c-perm-single-deny', [
      { seq: 1, kind: 'permission', tool: 'Edit', requestId: 'req-sd' },
    ]);
    renderChat('c-perm-single-deny', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    fireEvent.click(screen.getByTestId('permission-deny'));
    fireEvent.click(screen.getByTestId('permission-deny-confirm'));
    expect(screen.getByTestId('permission').getAttribute('data-resolved')).toBe('deny');
    expect(send).toHaveBeenCalledWith({
      type: 'chat.permission_response',
      chatId: 'c-perm-single-deny',
      requestId: 'req-sd',
      approve: false,
    });
  });

  it('sends the typed reason with a deny', () => {
    const send = vi.fn();
    seedChat('c-perm-reason', [{ seq: 1, kind: 'permission', tool: 'Edit', requestId: 'req-rs' }]);
    renderChat('c-perm-reason', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    fireEvent.click(screen.getByTestId('permission-deny'));
    // Typing digits in the box must not fire the 1/2/3 chords.
    fireEvent.change(screen.getByTestId('permission-reason-input'), {
      target: { value: 'use 3 files not 1' },
    });
    fireEvent.keyDown(screen.getByTestId('permission-reason-input'), { key: '1' });
    expect(screen.getByTestId('permission').getAttribute('data-resolved')).toBeNull();
    fireEvent.click(screen.getByTestId('permission-deny-confirm'));
    expect(send).toHaveBeenCalledWith({
      type: 'chat.permission_response',
      chatId: 'c-perm-reason',
      requestId: 'req-rs',
      approve: false,
      decision: 'deny',
      reason: 'use 3 files not 1',
    });
  });

  it('renders a permission card with no description (no trailing " — ..." suffix)', () => {
    seedChat('c-perm-nodesc', [{ seq: 1, kind: 'permission', tool: 'Bash', requestId: 'req-nd' }], {
      permissionMode: 'default',
    });
    renderChat('c-perm-nodesc');
    expect(screen.getByTestId('permission').textContent).toBe(
      'BashApprove 1Yes, allow all Bash during this session 2Deny 3',
    );
  });

  it('a permission approve with no connected ws surfaces "not connected" and stays unresolved', () => {
    seedChat('c-perm-nows', [{ seq: 1, kind: 'permission', tool: 'Edit', requestId: 'req-nows' }]);
    renderChat('c-perm-nows', null);
    clickApprove();
    expect(screen.getByTestId('permission').getAttribute('data-resolved')).toBeNull();
    expect(useUiStore.getState().errors.some((e) => /not connected/i.test(e.message))).toBe(true);
  });

  it('a permission approve whose ws.send throws still resolves optimistically and is held for redelivery', () => {
    // Todoist: "questions are timing out after I answer them" — a send
    // that fails at the moment of the tap (a zombie link, a mid-reconnect
    // socket) used to block the card AND surface an error the user could do
    // nothing useful with. It now resolves the card like any other answer and
    // lets `permissionDeliveryTracker` redeliver once the link is good,
    // rather than leaving an already-answered question stuck looking pending.
    const send = vi.fn(() => {
      throw new Error('socket gone');
    });
    seedChat('c-perm-throws', [
      { seq: 1, kind: 'permission', tool: 'Edit', requestId: 'req-throws' },
    ]);
    renderChat('c-perm-throws', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    clickApprove();
    expect(screen.getByTestId('permission').getAttribute('data-resolved')).toBe('approve');
    expect(useUiStore.getState().errors.some((e) => /permission failed/i.test(e.message))).toBe(
      false,
    );
    // Still pending delivery — the host never actually heard the first
    // attempt land.
    expect(permissionDeliveryTracker.size()).toBe(1);
  });

  it('resolving a permission with no matching pending diff leaves it untouched (both no-diff and mismatched-request cases)', () => {
    // Case 1: no pending diff at all.
    seedChat('c-perm-nodiff', [
      { seq: 1, kind: 'permission', tool: 'Edit', requestId: 'req-nodiff' },
    ]);
    renderChat('c-perm-nodiff', { send: vi.fn(), requestHistory: vi.fn() } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    clickApprove();
    expect(useUiStore.getState().pendingDiffByChat['c-perm-nodiff']).toBeUndefined();
  });

  it('resolving a permission whose requestId does not match the pending diff leaves the diff untouched', () => {
    seedChat('c-perm-mismatch', [
      { seq: 1, kind: 'permission', tool: 'Edit', requestId: 'req-mismatch' },
    ]);
    useUiStore.getState().setPendingDiff({
      requestId: 'some-other-request',
      chatId: 'c-perm-mismatch',
      tool: 'Edit',
      filePath: 'src/x.ts',
      original: 'a',
      modified: 'b',
    });
    renderChat('c-perm-mismatch', {
      send: vi.fn(),
      requestHistory: vi.fn(),
    } as unknown as Parameters<typeof ChatRoute>[0]['ws']);
    clickApprove();
    expect(useUiStore.getState().pendingDiffByChat['c-perm-mismatch']?.requestId).toBe(
      'some-other-request',
    );
  });

  // ---- Composer wiring: send / stop / unqueue / retry ----

  it('sends a message through the composer: optimistic echo + ws chat.input', async () => {
    const send = vi.fn();
    seedChat('c-send', []);
    renderChat('c-send', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    const composer = screen.getByTestId('composer-input');
    fireEvent.change(composer, { target: { value: 'hello host' } });
    fireEvent.keyDown(composer, { key: 'Enter', metaKey: true });
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'chat.input', chatId: 'c-send', message: 'hello host' }),
      ),
    );
    const timeline = useChatStore.getState().timelines['c-send'];
    expect(
      timeline?.some(
        (e) => e.kind === 'message' && e.role === 'user' && e.content === 'hello host',
      ),
    ).toBe(true);
  });

  it('carries the per-chat Tools panel OFF set onto the chat.input (patch/todo — turn tools off)', async () => {
    const send = vi.fn();
    useToolsStore.getState()._reset();
    useToolsStore.getState().toggle('c-tools-send', 'Bash');
    seedChat('c-tools-send', []);
    renderChat('c-tools-send', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    const composer = screen.getByTestId('composer-input');
    fireEvent.change(composer, { target: { value: 'run something' } });
    fireEvent.keyDown(composer, { key: 'Enter', metaKey: true });
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'chat.input', disabledTools: ['Bash'] }),
      ),
    );
    useToolsStore.getState()._reset();
  });

  it('sends no disabledTools when every tool is on (default)', async () => {
    const send = vi.fn();
    useToolsStore.getState()._reset();
    seedChat('c-tools-none', []);
    renderChat('c-tools-none', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    const composer = screen.getByTestId('composer-input');
    fireEvent.change(composer, { target: { value: 'hi' } });
    fireEvent.keyDown(composer, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send).toHaveBeenCalledWith(
      expect.not.objectContaining({ disabledTools: expect.anything() }),
    );
  });

  it('sending with no connected ws surfaces "not connected" and does not touch the timeline', () => {
    seedChat('c-send-nows', []);
    renderChat('c-send-nows', null);
    const composer = screen.getByTestId('composer-input');
    fireEvent.change(composer, { target: { value: 'hello' } });
    fireEvent.keyDown(composer, { key: 'Enter', metaKey: true });
    expect(useUiStore.getState().errors.some((e) => /not connected/i.test(e.message))).toBe(true);
    expect(useChatStore.getState().timelines['c-send-nows']?.length ?? 0).toBe(0);
  });

  it('Stop button sends chat.stop_request while the chat is running', () => {
    const send = vi.fn();
    seedChat('c-stop', [{ seq: 1, kind: 'message', role: 'user', content: 'go' }]);
    useChatStore.setState((s) => ({
      chats: {
        ...s.chats,
        ['c-stop']: { ...s.chats['c-stop']!, chatStatus: { state: 'running', since: 0 } },
      },
    }));
    renderChat('c-stop', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    fireEvent.click(screen.getByTestId('stop-btn'));
    expect(send).toHaveBeenCalledWith({ type: 'chat.stop_request', chatId: 'c-stop' });
  });

  // spec/12 § Continue — the interruption line carries Continue while the server
  // says the chat is Interrupted, and the click is a chat.continue_request.
  it('the interrupted line has a Continue that sends chat.continue_request, only while Interrupted', () => {
    const send = vi.fn();
    seedChat('c-cut', [
      { seq: 1, kind: 'message', role: 'user', content: 'go' },
      { seq: 2, kind: 'message', role: 'system', content: 'Turn interrupted by restart' },
    ]);
    const setStatus = (state: string): void =>
      useChatStore.setState((s) => ({
        chats: {
          ...s.chats,
          ['c-cut']: {
            ...s.chats['c-cut']!,
            chatStatus: { state, since: 1 } as never,
          },
        },
      }));
    setStatus('interrupted');
    const { unmount } = renderChat('c-cut', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    expect(screen.getByTestId('turn-cut-off')).toHaveTextContent('Turn interrupted');
    fireEvent.click(screen.getByTestId('turn-cut-off-continue'));
    expect(send).toHaveBeenCalledWith({ type: 'chat.continue_request', chatId: 'c-cut' });
    unmount();

    setStatus('running');
    renderChat('c-cut');
    expect(screen.getByTestId('turn-cut-off')).toBeInTheDocument();
    expect(screen.queryByTestId('turn-cut-off-continue')).not.toBeInTheDocument();
  });

  it('Stop with no connected ws surfaces "not connected"', () => {
    seedChat('c-stop-nows', [{ seq: 1, kind: 'message', role: 'user', content: 'go' }]);
    useChatStore.setState((s) => ({
      chats: {
        ...s.chats,
        ['c-stop-nows']: { ...s.chats['c-stop-nows']!, chatStatus: { state: 'running', since: 0 } },
      },
    }));
    renderChat('c-stop-nows', null);
    fireEvent.click(screen.getByTestId('stop-btn'));
    expect(useUiStore.getState().errors.some((e) => /not connected/i.test(e.message))).toBe(true);
  });

  it('Stop whose ws.send throws surfaces "stop failed: …"', () => {
    const send = vi.fn(() => {
      throw new Error('closed');
    });
    seedChat('c-stop-throws', [{ seq: 1, kind: 'message', role: 'user', content: 'go' }]);
    useChatStore.setState((s) => ({
      chats: {
        ...s.chats,
        ['c-stop-throws']: {
          ...s.chats['c-stop-throws']!,
          chatStatus: { state: 'running', since: 0 },
        },
      },
    }));
    renderChat('c-stop-throws', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    fireEvent.click(screen.getByTestId('stop-btn'));
    expect(
      useUiStore
        .getState()
        .errors.some((e) => /stop failed closed/i.test(`${e.message} ${e.detail}`)),
    ).toBe(true);
  });

  it('removes a queued (type-ahead) turn via its × affordance and fires chat.unqueue_request', () => {
    const send = vi.fn();
    seedChat('c-unqueue', [
      {
        seq: 1,
        kind: 'message',
        role: 'user',
        content: 'queued turn',
        queued: true,
        localId: 'Q1',
      },
    ]);
    renderChat('c-unqueue', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    expect(screen.getByTestId('queued-tools')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('queued-remove'));
    expect(send).toHaveBeenCalledWith({
      type: 'chat.unqueue_request',
      chatId: 'c-unqueue',
      localId: 'Q1',
    });
    // Nothing is removed until the server's `chat.dequeued` says so.
    expect(useChatStore.getState().timelines['c-unqueue']?.some((e) => e.localId === 'Q1')).toBe(
      true,
    );
  });

  it('a refused remove says why and keeps the message queued', () => {
    seedChat('c-unqueue-refused', [
      { seq: 1, kind: 'message', role: 'user', content: 'x', queued: true, localId: 'Q9' },
    ]);
    renderChat('c-unqueue-refused', null);
    act(() => {
      useChatStore.getState().applyEvent({
        type: 'chat.queue_refused',
        chatId: 'c-unqueue-refused',
        localId: 'Q9',
        action: 'unqueue',
        reason: 'delivered',
      });
    });
    expect(useUiStore.getState().errors.some((e) => /can't be removed/.test(toastText(e)))).toBe(
      true,
    );
    expect(screen.getByTestId('queued-tools')).toBeInTheDocument();
  });

  it('a refused edit says why and puts the edited text in the composer', () => {
    const send = vi.fn();
    seedChat('c-edit-refused', [
      { seq: 1, kind: 'message', role: 'user', content: 'old', queued: true, localId: 'E9' },
    ]);
    renderChat('c-edit-refused', wsMock(send));
    fireEvent.click(screen.getByTestId('msg-content'));
    const box = screen.getByTestId('msg-edit-input') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'new text' } });
    fireEvent.click(screen.getByTestId('msg-edit-save'));
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'chat.edit_queued_request',
        localId: 'E9',
        message: 'new text',
      }),
    );
    act(() => {
      useChatStore.getState().applyEvent({
        type: 'chat.queue_refused',
        chatId: 'c-edit-refused',
        localId: 'E9',
        action: 'edit',
        reason: 'delivered',
      });
    });
    expect(useUiStore.getState().errors.some((e) => /can't be edited/.test(toastText(e)))).toBe(
      true,
    );
    expect((screen.getByTestId('composer-input') as HTMLTextAreaElement).value).toBe('new text');
  });

  it('unqueue whose ws.send throws surfaces "unqueue failed: …" (local removal already happened)', () => {
    const send = vi.fn(() => {
      throw new Error('down');
    });
    seedChat('c-unqueue-throws', [
      { seq: 1, kind: 'message', role: 'user', content: 'x', queued: true, localId: 'Q3' },
    ]);
    renderChat('c-unqueue-throws', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    fireEvent.click(screen.getByTestId('queued-remove'));
    expect(
      useUiStore
        .getState()
        .errors.some((e) => /unqueue failed down/i.test(`${e.message} ${e.detail}`)),
    ).toBe(true);
  });

  // spec/04 ## Message queueing § Promote — the ↑ affordance on a queued turn.
  it('promotes a queued turn via its ↑ affordance: fires chat.promote_request WITHOUT reordering the queued block', () => {
    const send = vi.fn();
    seedChat('c-promote', [
      { seq: 1, kind: 'message', role: 'user', content: 'settled' },
      {
        seq: 2,
        kind: 'message',
        role: 'user',
        content: 'first',
        queued: true,
        localId: 'Q1',
      },
      {
        seq: 3,
        kind: 'message',
        role: 'user',
        content: 'second',
        queued: true,
        localId: 'Q2',
      },
    ]);
    renderChat('c-promote', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    // Promote the SECOND queued turn.
    fireEvent.click(screen.getAllByTestId('queued-promote')[1]!);
    expect(send).toHaveBeenCalledWith({
      type: 'chat.promote_request',
      chatId: 'c-promote',
      localId: 'Q2',
    });
    const ids = useChatStore.getState().timelines['c-promote']?.map((e) => e.localId);
    // Q1 (queued above Q2) is pushed along with it too, not shoved behind it —
    // the host is the sole authority on queue order, so nothing local moves.
    expect(ids).toEqual([undefined, 'Q1', 'Q2']);
  });

  // spec/14 § Running-turn controls — hovering or focusing ↑ shows its scope: the
  // message and every one above it are outlined (they would go), the ones below
  // fade (they would stay queued). Leaving clears it.
  it('hovering ↑ on the 2nd of three outlines the first two and fades the third', () => {
    seedChat('c-scope', [
      { seq: 1, kind: 'message', role: 'user', content: 'a', queued: true, localId: 'S1' },
      { seq: 2, kind: 'message', role: 'user', content: 'b', queued: true, localId: 'S2' },
      { seq: 3, kind: 'message', role: 'user', content: 'c', queued: true, localId: 'S3' },
    ]);
    renderChat('c-scope');
    const scopes = (): (string | null)[] =>
      screen.getAllByTestId('msg').map((m) => m.getAttribute('data-queue-scope'));
    expect(scopes()).toEqual([null, null, null]);
    const up = screen.getAllByTestId('queued-promote');
    fireEvent.mouseEnter(up[1]!);
    expect(scopes()).toEqual(['send', 'send', 'stay']);
    expect(screen.getAllByTestId('msg')[2]).toHaveClass('scope-stay');
    expect(screen.getAllByTestId('msg')[0]).toHaveClass('scope-send');
    fireEvent.mouseLeave(up[1]!);
    expect(scopes()).toEqual([null, null, null]);
    fireEvent.focus(up[0]!);
    expect(scopes()).toEqual(['send', 'stay', 'stay']);
    fireEvent.blur(up[0]!);
    expect(scopes()).toEqual([null, null, null]);
  });

  it('a queued message has ↑ ✎ × in that order, labelled, and no status text', () => {
    seedChat('c-controls', [
      { seq: 1, kind: 'message', role: 'user', content: 'a', queued: true, localId: 'K1' },
    ]);
    renderChat('c-controls');
    const tools = screen.getByTestId('queued-tools');
    expect(tools.textContent).toBe('');
    expect([...tools.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Send now',
      'Edit',
      'Remove',
    ]);
  });

  it('promote with no ws does not throw, and does not reorder the queue', () => {
    seedChat('c-promote-nows', [
      { seq: 1, kind: 'message', role: 'user', content: 'a', queued: true, localId: 'P1' },
      { seq: 2, kind: 'message', role: 'user', content: 'b', queued: true, localId: 'P2' },
    ]);
    renderChat('c-promote-nows', null);
    fireEvent.click(screen.getAllByTestId('queued-promote')[1]!);
    expect(useChatStore.getState().timelines['c-promote-nows']?.map((e) => e.localId)).toEqual([
      'P1',
      'P2',
    ]);
  });

  it('promote whose ws.send throws surfaces "promote failed: …"', () => {
    const send = vi.fn(() => {
      throw new Error('down');
    });
    seedChat('c-promote-throws', [
      { seq: 1, kind: 'message', role: 'user', content: 'a', queued: true, localId: 'R1' },
      { seq: 2, kind: 'message', role: 'user', content: 'b', queued: true, localId: 'R2' },
    ]);
    renderChat('c-promote-throws', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    fireEvent.click(screen.getAllByTestId('queued-promote')[1]!);
    expect(
      useUiStore
        .getState()
        .errors.some((e) => /promote failed down/i.test(`${e.message} ${e.detail}`)),
    ).toBe(true);
  });

  // spec/04 ## Message queueing — sending never interrupts. 2026-09-29: every
  // message the user sent into a running turn killed it 1-2s later, via ⌘↵'s
  // send-and-promote or a second ↵ in the emptied composer promoting the
  // message just sent. Only Stop, Esc and a queued message's ↑ interrupt.
  // `dev-harness.tsx` renders ChatRoute with `ws={null}`, so the frames are
  // only observable here.
  describe('sending while a turn runs only queues (spec/04 § Message queueing)', () => {
    const types = (send: ReturnType<typeof vi.fn>): string[] =>
      send.mock.calls.map((c) => (c[0] as { type: string }).type);

    it('⌘↵ and Ctrl+↵ with text send the input and nothing else', async () => {
      const send = vi.fn();
      seedChat('c-cmd-running', [{ seq: 1, kind: 'message', role: 'user', content: 'go' }], {
        chatStatus: { state: 'running', since: 0 },
      });
      renderChat('c-cmd-running', wsMock(send));
      const composer = screen.getByTestId('composer-input');
      fireEvent.change(composer, { target: { value: 'actually do this' } });
      fireEvent.keyDown(composer, { key: 'Enter', metaKey: true });
      // A second send inside the first's in-flight window is ignored on purpose
      // (Composer.doubleEnter), so let the first land before the Ctrl+↵ one.
      // The frame goes out before the in-flight flag clears, so on a slow run
      // the first Ctrl+↵ can still be ignored: retry the key, not the text. A
      // sent composer is empty, so a retry after the send is a no-op.
      await waitFor(() => expect(types(send).filter((t) => t === 'chat.input')).toHaveLength(1));
      fireEvent.change(composer, { target: { value: 'and this' } });
      await waitFor(() => {
        fireEvent.keyDown(composer, { key: 'Enter', ctrlKey: true });
        expect(types(send).filter((t) => t === 'chat.input')).toHaveLength(2);
      });
      expect(types(send)).not.toContain('chat.promote_request');
      expect(types(send)).not.toContain('chat.stop_request');
    });

    it('↵ then another ↵ (or ⌘↵) on the emptied composer sends once and interrupts nothing', async () => {
      const send = vi.fn();
      seedChat(
        'c-double-enter',
        [
          { seq: 1, kind: 'message', role: 'user', content: 'running' },
          {
            seq: 2,
            kind: 'message',
            role: 'user',
            content: 'first',
            queued: true,
            localId: 'H1',
          },
        ],
        { chatStatus: { state: 'running', since: 0 } },
      );
      renderChat('c-double-enter', wsMock(send));
      const composer = screen.getByTestId('composer-input');
      fireEvent.change(composer, { target: { value: 'still slow' } });
      fireEvent.keyDown(composer, { key: 'Enter' });
      fireEvent.keyDown(composer, { key: 'Enter' });
      fireEvent.keyDown(composer, { key: 'Enter', metaKey: true });
      await waitFor(() => expect(types(send).filter((t) => t === 'chat.input')).toHaveLength(1));
      expect(types(send)).not.toContain('chat.promote_request');
    });

    it('the queued ↑ still promotes — the deliberate interrupt stays', () => {
      const send = vi.fn();
      seedChat(
        'c-up-still',
        [
          { seq: 1, kind: 'message', role: 'user', content: 'running' },
          {
            seq: 2,
            kind: 'message',
            role: 'user',
            content: 'first',
            queued: true,
            localId: 'U1',
          },
        ],
        { chatStatus: { state: 'running', since: 0 } },
      );
      renderChat('c-up-still', wsMock(send));
      const up = screen.getByTestId('queued-promote');
      expect(up).toHaveAttribute('aria-label', 'Send now');
      expect(up).toHaveAttribute('title', 'Send now');
      expect(screen.getByTestId('queued-edit')).toHaveAttribute('aria-label', 'Edit');
      // Order on the line: ↑ Send now, ✎ Edit, × Remove.
      expect(
        screen.getByTestId('queued-tools').querySelectorAll('button[data-testid^="queued-"]'),
      ).toHaveLength(3);
      expect(
        [...screen.getByTestId('queued-tools').querySelectorAll('button')].map((b) =>
          b.getAttribute('data-testid'),
        ),
      ).toEqual(['queued-promote', 'queued-edit', 'queued-remove']);
      expect(screen.getByTestId('queued-remove')).toHaveAttribute('aria-label', 'Remove');
      fireEvent.click(up);
      expect(send).toHaveBeenCalledWith({
        type: 'chat.promote_request',
        chatId: 'c-up-still',
        localId: 'U1',
      });
    });
  });

  it('a queued message with no localId shows the Queued badge but no remove control', () => {
    seedChat('c-queued-nolocal', [
      { seq: 1, kind: 'message', role: 'user', content: 'x', queued: true },
    ]);
    renderChat('c-queued-nolocal');
    expect(screen.getByTestId('queued-tools')).toBeInTheDocument();
    expect(screen.queryByTestId('queued-remove')).not.toBeInTheDocument();
  });

  // spec/04 ## Message queueing — the chip says WHEN a queued turn goes in, as
  // the server states it (`chat.queued.delivery`).
  it('numbers the queued block and says when each goes in, from the server delivery', () => {
    const d = (when: 'tool' | 'turn') => ({ when, since: 0 });
    seedChat('c-queue-pos', [
      { seq: 1, kind: 'message', role: 'user', content: 'settled' },
      { seq: 2, kind: 'message', role: 'assistant', content: 'reply' },
      {
        seq: 3,
        kind: 'message',
        role: 'user',
        content: 'a',
        queued: true,
        delivery: d('tool'),
        localId: 'N1',
      },
      {
        seq: 4,
        kind: 'message',
        role: 'user',
        content: 'b',
        queued: true,
        delivery: d('tool'),
        localId: 'N2',
      },
      {
        seq: 5,
        kind: 'message',
        role: 'user',
        content: 'c',
        queued: true,
        delivery: d('turn'),
        localId: 'N3',
      },
    ]);
    renderChat('c-queue-pos');
    // Counted over the queued block only — the settled turns above it do not
    // push the first queued message to "3rd".
    expect(
      screen.getAllByTestId('queued-tools').map((el) => el.getAttribute('aria-label')),
    ).toEqual(['Queued', 'Queued', 'Queued']);
  });

  it('reads Queued from a server that states no delivery', () => {
    seedChat('c-queue-old', [
      { seq: 1, kind: 'message', role: 'user', content: 'a', queued: true, localId: 'O1' },
      { seq: 2, kind: 'message', role: 'user', content: 'b', queued: true, localId: 'O2' },
    ]);
    renderChat('c-queue-old');
    expect(
      screen.getAllByTestId('queued-tools').map((el) => el.getAttribute('aria-label')),
    ).toEqual(['Queued', 'Queued']);
  });

  it('says what a held message waits on, and reads a stuck one like any waiting message (no Not sent)', () => {
    seedChat('c-queue-held', [
      {
        seq: 1,
        kind: 'message',
        role: 'user',
        content: 'a',
        queued: true,
        delivery: { when: 'held', reason: 'approval', since: 0 },
        localId: 'H1',
      },
      {
        seq: 2,
        kind: 'message',
        role: 'user',
        content: 'b',
        queued: true,
        delivery: { when: 'stuck', since: Date.now() - 4 * 60_000 },
        localId: 'H2',
      },
    ]);
    renderChat('c-queue-held', wsMock(vi.fn()));
    const chips = screen.getAllByTestId('queued-tools');
    expect(chips[0]).toHaveAttribute('aria-label', 'Waiting for your approval');
    expect(chips[1]!.getAttribute('aria-label')).not.toMatch(/not sent/i);
    expect(chips[1]).toHaveAttribute('data-tone', 'normal');
    expect(screen.getAllByTestId('queued-remove')).toHaveLength(2);
  });

  // spec/04 ## Message queueing — waiting on a running turn and waiting on the
  // host to reconnect are different states and must not read alike.
  it('a message the server holds for an away host reads as waiting for the host', () => {
    seedChat(
      'c-queue-vs-offline',
      [
        { seq: 1, kind: 'message', role: 'user', content: 'x', deliveryPending: true },
        {
          seq: 2,
          kind: 'message',
          role: 'user',
          content: 'y',
          queued: true,
          delivery: { when: 'held', reason: 'host_away', since: 0 },
          localId: 'V1',
        },
      ],
      {
        chatStatus: {
          state: 'queued_offline',
          away: 'offline',
          awaySince: 1,
          hostName: 'Mac',
          since: 0,
        },
      },
    );
    renderChat('c-queue-vs-offline');
    expect(screen.getByTestId('queued-tools')).toHaveAttribute(
      'aria-label',
      'Waiting for the host to come back',
    );
    expect(screen.getByTestId('delivery-pending')).toHaveTextContent('Waiting');
  });

  // spec/04 ## Message queueing — nothing interrupts on a timer. The 30s
  // auto-interrupt countdown is gone (2026-09-29: queued messages must wait
  // for the running turn, not cut it off).
  it('a queued message never interrupts the running turn by itself', () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn();
      seedChat(
        'c-no-auto',
        [
          { seq: 1, kind: 'message', role: 'user', content: 'long job' },
          {
            seq: 2,
            kind: 'message',
            role: 'user',
            content: 'next',
            queued: true,
            localId: 'A1',
          },
        ],
        { chatStatus: { state: 'running', since: 0 } },
      );
      renderChat('c-no-auto', { send, requestHistory() {} } as unknown as Parameters<
        typeof ChatRoute
      >[0]['ws']);
      act(() => {
        vi.advanceTimersByTime(10 * 60_000);
      });
      expect(send.mock.calls.map((c) => (c[0] as { type: string }).type)).not.toContain(
        'chat.promote_request',
      );
      expect(document.querySelector('.queued-countdown')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('taps "retry" on a failed delivery, which re-sends the same localId over the active ws', () => {
    const send = vi.fn();
    seedChat('c-retry', [
      {
        seq: 1,
        kind: 'message',
        role: 'user',
        content: 'retry me',
        localId: 'L-retry',
        deliveryFailed: true,
      },
    ]);
    // Seed the tracker's own pending-entry bookkeeping so `retry()` finds it
    // (mirrors a real failed delivery: submit() was called, then the timeout
    // path called failDelivery without ever removing the pending entry).
    deliveryTracker.submit('c-retry', 'retry me', 'L-retry');
    setActiveWs({ send, requestHistory() {} } as unknown as Parameters<typeof ChatRoute>[0]['ws']);
    renderChat('c-retry');
    expect(screen.getByTestId('delivery-failed')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('delivery-retry'));
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'chat.input',
        chatId: 'c-retry',
        message: 'retry me',
        localId: 'L-retry',
      }),
    );
  });

  it('a delivery-failed message with no localId shows the failed state but no retry control', () => {
    seedChat('c-failed-nolocal', [
      { seq: 1, kind: 'message', role: 'user', content: 'x', deliveryFailed: true },
    ]);
    renderChat('c-failed-nolocal');
    expect(screen.getByTestId('delivery-failed')).toBeInTheDocument();
    expect(screen.queryByTestId('delivery-retry')).not.toBeInTheDocument();
  });

  it('a turnFailed message (sdk_error, spec/12) renders the same failed treatment as an undelivered one, with no bare error-code row', () => {
    seedChat('c-turn-failed', [
      {
        seq: 1,
        kind: 'message',
        role: 'user',
        content: 'do the thing',
        localId: 'L-turn',
        turnFailed: true,
        turnErrorMessage: 'something broke',
        turnFailedSeq: 5,
      },
    ]);
    renderChat('c-turn-failed');
    expect(screen.getByTestId('turn-failed')).toBeInTheDocument();
    expect(screen.getByTestId('turn-failed')).toHaveTextContent('Turn failed.');
    // The host's text is behind the Details disclosure, not a standalone row.
    expect(screen.getByTestId('turn-failed-detail')).toHaveTextContent('something broke');
    expect(screen.queryByTestId('turn-failed-reason')).not.toBeInTheDocument();
    expect(screen.queryByTestId('delivery-failed')).not.toBeInTheDocument();
  });

  it('a context-length turn failure says the input is too large and that an unchanged retry will fail', () => {
    seedChat('c-turn-ctx', [
      {
        seq: 1,
        kind: 'message',
        role: 'user',
        content: 'do the thing',
        localId: 'L-turn-ctx',
        turnFailed: true,
        turnErrorMessage:
          '400 context_length_exceeded: Your input exceeds the context window of this model.',
        turnFailedSeq: 5,
      },
    ]);
    renderChat('c-turn-ctx');
    expect(screen.getByTestId('turn-failed')).toHaveAttribute(
      'data-failure-kind',
      'context_length',
    );
    expect(screen.getByTestId('turn-failed-reason')).toHaveTextContent(/too large/i);
    expect(screen.getByTestId('turn-failed-reason')).toHaveTextContent(/fail again/);
    expect(screen.getByTestId('turn-retry')).toHaveTextContent('Retry anyway');
    expect(screen.getByTestId('turn-failed-detail')).toHaveTextContent('context_length_exceeded');
  });

  it('tapping "retry" on a turnFailed message re-runs it IN PLACE: a fresh localId naming the original seq, and no second bubble', () => {
    const send = vi.fn();
    seedChat('c-turn-retry', [
      {
        seq: 1,
        kind: 'message',
        role: 'user',
        content: 'do the thing',
        localId: 'L-turn-old',
        turnFailed: true,
        turnErrorMessage: 'something broke',
        turnFailedSeq: 5,
      },
    ]);
    renderChat('c-turn-retry', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    fireEvent.click(screen.getByTestId('turn-retry'));
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'chat.input',
        chatId: 'c-turn-retry',
        message: 'do the thing',
        retryOfSeq: 1,
      }),
    );
    const sentLocalId = send.mock.calls[0]?.[0]?.localId;
    expect(sentLocalId).toBeDefined();
    expect(sentLocalId).not.toBe('L-turn-old');
    // Nothing new is drawn: the host's re-sent turn folds into this bubble.
    const tl = useChatStore.getState().timelines['c-turn-retry'] ?? [];
    expect(tl.filter((e) => e.kind === 'message' && e.role === 'user')).toHaveLength(1);
    expect(tl.some((e) => e.localId === sentLocalId)).toBe(false);
  });

  // spec/12 § Retry vs Continue — a turn that failed partway (e.g. out of usage
  // an hour in) offers both: Retry restarts from the message, Continue keeps the
  // work done so far and nudges the agent on.
  it('a turnFailed message offers Continue, which sends a fresh nudge turn and keeps the failed bubble', () => {
    const send = vi.fn();
    seedChat('c-turn-fail-continue', [
      {
        seq: 1,
        kind: 'message',
        role: 'user',
        content: 'do the long thing',
        localId: 'L-fail-old',
        turnFailed: true,
        turnErrorMessage: 'something broke',
        turnFailedSeq: 5,
      },
    ]);
    renderChat('c-turn-fail-continue', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    expect(screen.getByTestId('turn-retry')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('turn-failed-continue'));
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'chat.input',
        chatId: 'c-turn-fail-continue',
        message: 'Continue',
      }),
    );
    expect(send.mock.calls[0]?.[0]?.retryOfSeq).toBeUndefined();
  });

  it('a permanent turn failure (context too large) offers no Continue', () => {
    seedChat('c-turn-fail-perm', [
      {
        seq: 1,
        kind: 'message',
        role: 'user',
        content: 'x',
        localId: 'L-perm',
        turnFailed: true,
        turnErrorMessage: '400 context_length_exceeded: Your input exceeds the context window.',
        turnFailedSeq: 5,
      },
    ]);
    renderChat('c-turn-fail-perm');
    expect(screen.queryByTestId('turn-failed-continue')).not.toBeInTheDocument();
  });

  // spec/14 § Running-turn controls — the server states how the last turn ended
  // (`chatStatus.lastEnd`); the line is drawn from that, with Continue on a stop,
  // never "retry", which would resubmit text the agent already has in context.
  it('a stopped end shows "Stopped" (muted, not the failed line) with Continue', () => {
    seedChat(
      'c-turn-stopped',
      [{ seq: 1, kind: 'message', role: 'user', content: 'refactor the scheduler' }],
      { chatStatus: { state: 'idle', since: 0, lastEnd: { turnId: 't1', cause: 'stopped' } } },
    );
    renderChat('c-turn-stopped');
    const line = screen.getByTestId('turn-stopped');
    expect(line).toHaveTextContent('Stopped');
    expect(screen.getByTestId('turn-stopped-continue')).toHaveTextContent('Continue');
    expect(screen.queryByTestId('turn-failed')).not.toBeInTheDocument();
    expect(screen.queryByTestId('delivery-failed')).not.toBeInTheDocument();
  });

  it("a stop by something other than the user draws no line and no Continue; an old host's stop with no stoppedBy reads as the user's", () => {
    seedChat('c-stop-other', [{ seq: 1, kind: 'message', role: 'user', content: 'x' }], {
      chatStatus: {
        state: 'idle',
        since: 0,
        lastEnd: { turnId: 't1', cause: 'stopped', stoppedBy: 'other' },
      },
    });
    renderChat('c-stop-other');
    expect(screen.queryByTestId('turn-stopped')).not.toBeInTheDocument();
    expect(screen.queryByTestId('turn-stopped-continue')).not.toBeInTheDocument();
    cleanup();
    seedChat('c-stop-user', [{ seq: 1, kind: 'message', role: 'user', content: 'x' }], {
      chatStatus: {
        state: 'idle',
        since: 0,
        lastEnd: { turnId: 't1', cause: 'stopped', stoppedBy: 'user' },
      },
    });
    renderChat('c-stop-user');
    expect(screen.getByTestId('turn-stopped')).toHaveTextContent('Stopped');
  });

  it('an interrupted end draws no label at all', () => {
    seedChat(
      'c-turn-interrupted',
      [{ seq: 1, kind: 'message', role: 'user', content: 'rename the config module' }],
      {
        chatStatus: { state: 'running', since: 0, lastEnd: { turnId: 't1', cause: 'interrupted' } },
      },
    );
    renderChat('c-turn-interrupted');
    expect(screen.queryByTestId('turn-interrupted')).not.toBeInTheDocument();
    expect(screen.queryByTestId('turn-stopped')).not.toBeInTheDocument();
    expect(screen.queryByText(/Interrupted by/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('turn-stopped-continue')).not.toBeInTheDocument();
  });

  it('a completed or failed end draws no line of its own', () => {
    for (const cause of ['completed', 'failed', 'cut-off'] as const) {
      seedChat(`c-end-${cause}`, [{ seq: 1, kind: 'message', role: 'user', content: 'x' }], {
        chatStatus: { state: 'idle', since: 0, lastEnd: { turnId: 't1', cause } },
      });
    }
    renderChat('c-end-completed');
    expect(screen.queryByTestId('turn-stopped')).not.toBeInTheDocument();
    expect(screen.queryByTestId('turn-interrupted')).not.toBeInTheDocument();
  });

  it('a stop stays where the turn ended, by turn id, once later turns follow', () => {
    seedChat(
      'c-stop-place',
      [
        { seq: 1, kind: 'message', role: 'user', content: 'first' },
        { seq: 2, kind: 'message', role: 'assistant', content: 'partial reply' },
        { seq: 3, kind: 'message', role: 'user', content: 'second' },
        { seq: 4, kind: 'message', role: 'assistant', content: 'done' },
      ],
      { chatStatus: { state: 'idle', since: 0, lastEnd: { turnId: 't2', cause: 'completed' } } },
    );
    useChatStore
      .getState()
      .noteHistoryTurnEnds('c-stop-place', [{ turnId: 't1', cause: 'stopped', seq: 2 }]);
    renderChat('c-stop-place');
    const msgs = screen.getAllByTestId('msg');
    const line = screen.getByTestId('turn-stopped');
    expect(msgs[0]!.contains(line)).toBe(false);
    expect(msgs[1]!.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(msgs[2]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Only the newest end offers Continue; this one is history.
    expect(screen.queryByTestId('turn-stopped-continue')).not.toBeInTheDocument();
  });

  it('tapping "Continue" on a stopped turn sends a fresh nudge turn', () => {
    const send = vi.fn();
    seedChat(
      'c-stop-continue',
      [
        {
          seq: 1,
          kind: 'message',
          role: 'user',
          content: 'refactor the scheduler',
          localId: 'L-stop-old',
        },
      ],
      { chatStatus: { state: 'idle', since: 0, lastEnd: { turnId: 't1', cause: 'stopped' } } },
    );
    renderChat('c-stop-continue', { send, requestHistory() {} } as unknown as Parameters<
      typeof ChatRoute
    >[0]['ws']);
    fireEvent.click(screen.getByTestId('turn-stopped-continue'));
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'chat.input',
        chatId: 'c-stop-continue',
        message: 'Continue',
      }),
    );
    const sentLocalId = send.mock.calls[0]?.[0]?.localId;
    expect(sentLocalId).toBeDefined();
    expect(sentLocalId).not.toBe('L-stop-old');
    const tl = useChatStore.getState().timelines['c-stop-continue'] ?? [];
    expect(tl.find((e) => e.localId === sentLocalId)?.content).toBe('Continue');
  });

  it('shows "Sending…" for a delivery-pending message while the host is online', () => {
    usePresenceStore.getState().setHostOnline('d1', true);
    seedChat('c-pending-online', [
      { seq: 1, kind: 'message', role: 'user', content: 'x', deliveryPending: true },
    ]);
    renderChat('c-pending-online');
    expect(screen.getByTestId('delivery-pending')).toHaveTextContent('Sending…');
    expect(screen.getByTestId('delivery-pending-icon')).toHaveAttribute('data-icon', 'clock');
  });

  it('shows only "Waiting" for a delivery-pending message when the server says the host is away', () => {
    seedChat(
      'c-pending-offline',
      [{ seq: 1, kind: 'message', role: 'user', content: 'x', deliveryPending: true }],
      {
        chatStatus: {
          state: 'queued_offline',
          away: 'offline',
          awaySince: 1,
          hostName: 'Mac',
          since: 0,
        },
      },
    );
    renderChat('c-pending-offline');
    expect(screen.getByTestId('delivery-pending')).toHaveTextContent(/^Waiting$/);
    expect(screen.getByTestId('delivery-pending-icon')).toHaveAttribute('data-icon', 'clock');
  });

  it("reads the chat's own status, not presence: another host being up or down changes nothing", () => {
    usePresenceStore.setState({ connection: 'connected', hostsSeeded: true });
    usePresenceStore.getState().setHostOnline('d2', true);
    usePresenceStore.getState().setHostOnline('d1', false);
    seedChat('c-pending-other-host-up', [
      { seq: 1, kind: 'message', role: 'user', content: 'x', deliveryPending: true },
    ]);
    renderChat('c-pending-other-host-up');
    // Presence calls d1 offline, but the server's status for this chat says nothing is wrong.
    expect(screen.getByTestId('delivery-pending')).toHaveTextContent('Sending…');
    expect(screen.queryByTestId('host-banner')).toBeNull();
    usePresenceStore.getState().setHostOnline('d2', false);
    usePresenceStore.setState({ connection: 'offline', hostsSeeded: false });
  });

  it('a chat the server says is offline shows the one host banner', () => {
    seedChat('c-host-banner', [], {
      chatStatus: {
        state: 'host_offline',
        away: 'offline',
        awaySince: 1,
        hostName: 'Mac',
        since: 0,
      },
    });
    renderChat('c-host-banner');
    expect(screen.getAllByTestId('host-banner')).toHaveLength(1);
  });

  it('a deliveryPending AND queued message shows only the Queued chip, not the pending line', () => {
    seedChat('c-pending-and-queued', [
      {
        seq: 1,
        kind: 'message',
        role: 'user',
        content: 'x',
        deliveryPending: true,
        queued: true,
      },
    ]);
    renderChat('c-pending-and-queued');
    expect(screen.getByTestId('queued-tools')).toBeInTheDocument();
    expect(screen.queryByTestId('delivery-pending')).not.toBeInTheDocument();
  });

  // ---- TimelineEntry message-shape edge cases ----

  it('a message that is ENTIRELY a control token, with no attachments and not streaming, renders nothing', () => {
    seedChat('c-empty-strip', [
      { seq: 0, kind: 'message', role: 'user', content: '[[permission]]' },
      { seq: 1, kind: 'message', role: 'user', content: 'visible' },
    ]);
    renderChat('c-empty-strip');
    const msgs = screen.getAllByTestId('msg');
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.textContent).toContain('visible');
  });

  it('a still-streaming message with entirely-control-token content is still rendered (with the caret)', () => {
    seedChat('c-streaming-empty', [
      { seq: 0, kind: 'message', role: 'assistant', content: '[[edit]]', streaming: true },
    ]);
    renderChat('c-streaming-empty');
    expect(screen.getByTestId('msg')).toBeInTheDocument();
    expect(document.querySelector('.stream-caret')).not.toBeNull();
  });

  it('a message with content omitted entirely (undefined) is treated as empty text, not a crash', () => {
    seedChat('c-content-undefined', [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        streaming: true, // kept despite empty text — streaming entries always render
      },
    ]);
    renderChat('c-content-undefined');
    expect(screen.getByTestId('msg-content').textContent).toBe('');
  });

  it('an image-only message (no text) still renders because it carries attachments', () => {
    seedChat('c-image-only', [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: '',
        attachments: [{ id: 'att1', name: 'pic.png', mimeType: 'image/png', kind: 'image' }],
      },
    ]);
    renderChat('c-image-only');
    expect(screen.getByTestId('msg')).toBeInTheDocument();
    expect(screen.getByTestId('msg-attachments')).toBeInTheDocument();
  });

  it('a file (non-image) attachment renders as a link to the served copy', () => {
    seedChat('c-file-att', [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: 'see attached',
        attachments: [{ id: 'att2', name: 'notes.txt', mimeType: 'text/plain', kind: 'file' }],
      },
    ]);
    renderChat('c-file-att');
    const link = screen.getByTestId('msg-attachment-file');
    expect(link).toHaveAttribute('href', '/api/chats/c-file-att/attachment/att2');
    expect(link).toHaveTextContent('notes.txt');
  });

  it('clicking an inline image attachment opens the in-app lightbox; Escape/backdrop/close-button all close it', () => {
    seedChat('c-lightbox', [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: '',
        attachments: [{ id: 'att3', name: 'photo.png', mimeType: 'image/png', kind: 'image' }],
      },
    ]);
    renderChat('c-lightbox');
    fireEvent.click(screen.getByTestId('msg-attachment-img'));
    expect(screen.getByTestId('image-lightbox')).toBeInTheDocument();
    // Close via the × button.
    fireEvent.click(screen.getByTestId('lightbox-close'));
    expect(screen.queryByTestId('image-lightbox')).not.toBeInTheDocument();
    // Reopen, close via Escape.
    fireEvent.click(screen.getByTestId('msg-attachment-img'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('image-lightbox')).not.toBeInTheDocument();
    // Reopen, close via backdrop click.
    fireEvent.click(screen.getByTestId('msg-attachment-img'));
    fireEvent.click(screen.getByTestId('image-lightbox'));
    expect(screen.queryByTestId('image-lightbox')).not.toBeInTheDocument();
  });

  it('the lightbox Copy button writes the displayed image to the clipboard as a PNG', async () => {
    seedChat('c-lightbox-copy', [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: '',
        attachments: [{ id: 'att9', name: 'photo.png', mimeType: 'image/png', kind: 'image' }],
      },
    ]);
    const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    const fetchMock = vi.fn(async () => ({ ok: true, blob: async () => png }));
    vi.stubGlobal('fetch', fetchMock);
    const write = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { write }, configurable: true });
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(public items: Record<string, Blob>) {}
      },
    );
    renderChat('c-lightbox-copy');
    fireEvent.click(screen.getByTestId('msg-attachment-img'));
    fireEvent.click(screen.getByTestId('lightbox-copy'));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const item = (write.mock.calls[0] as unknown as [{ items: Record<string, Blob> }[]])[0][0]!;
    expect(Object.keys(item.items)).toEqual(['image/png']);
    // Copying does not close the viewer.
    expect(screen.getByTestId('image-lightbox')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('lightbox renders at the document root, so it fills the whole window instead of being trapped inside the chat panel', () => {
    seedChat('c-lightbox-portal', [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: '',
        attachments: [{ id: 'att6', name: 'wide.png', mimeType: 'image/png', kind: 'image' }],
      },
    ]);
    renderChat('c-lightbox-portal');
    fireEvent.click(screen.getByTestId('msg-attachment-img'));
    const box = screen.getByTestId('image-lightbox');
    // `.chat-main` sets `contain: layout`, which makes it the containing block
    // for any `position: fixed` descendant — an in-tree overlay would be
    // clipped to the chat panel. Portalling to <body> escapes that.
    expect(box.parentElement).toBe(document.body);
    expect(screen.getByTestId('msg-attachments').contains(box)).toBe(false);
    // Closing still tears the portal down.
    fireEvent.click(screen.getByTestId('lightbox-close'));
    expect(screen.queryByTestId('image-lightbox')).not.toBeInTheDocument();
  });

  it('lightbox: wheel zooms in, clicking the image toggles zoom, and dragging pans while zoomed', () => {
    seedChat('c-lightbox-zoom', [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: '',
        attachments: [{ id: 'att4', name: 'zoom.png', mimeType: 'image/png', kind: 'image' }],
      },
    ]);
    renderChat('c-lightbox-zoom');
    fireEvent.click(screen.getByTestId('msg-attachment-img'));
    const img = document.querySelector('.lightbox-img') as HTMLElement;
    // Click toggles to 2.5x zoom (scale > 1 → cursor grab, transform includes scale).
    fireEvent.click(img);
    expect(img.style.transform).toContain('scale(2.5)');
    // Click again resets to fit (scale 1).
    fireEvent.click(img);
    expect(img.style.transform).toContain('scale(1)');
    // A wheel event that lands exactly back on scale 1 (deltaY 0, already at
    // scale 1) re-centers the offset — the `next === 1` reset branch.
    fireEvent.wheel(img, { deltaY: 0 });
    expect(img.style.transform).toContain('translate(0px, 0px) scale(1)');
    // Wheel zooms toward >1 (the handler lives on the backdrop; the event
    // bubbles up from the image).
    fireEvent.wheel(img, { deltaY: -100 });
    expect(img.style.transform).not.toContain('scale(1)');
    // Click back to exactly fit (1), then re-zoom deterministically to 2.5x
    // for the drag assertion below.
    fireEvent.click(img); // scale > 1 → resets to 1
    fireEvent.click(img); // scale === 1 → zooms to 2.5x
    expect(img.style.transform).toContain('scale(2.5)');
    // Drag: pointerDown/Move/Up while zoomed pans the offset.
    (img as unknown as { setPointerCapture: () => void }).setPointerCapture = vi.fn();
    fireEvent.pointerDown(img, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(img, { clientX: 130, clientY: 90, pointerId: 1 });
    fireEvent.pointerUp(img, { pointerId: 1 });
    expect(img.style.transform).toContain('translate(30px, -10px)');
  });

  it('lightbox: pointerMove/pointerDown while NOT zoomed is a no-op (no pan)', () => {
    seedChat('c-lightbox-nozoom', [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: '',
        attachments: [{ id: 'att5', name: 'flat.png', mimeType: 'image/png', kind: 'image' }],
      },
    ]);
    renderChat('c-lightbox-nozoom');
    fireEvent.click(screen.getByTestId('msg-attachment-img'));
    const img = document.querySelector('.lightbox-img') as HTMLElement;
    fireEvent.pointerDown(img, { clientX: 50, clientY: 50, pointerId: 1 });
    fireEvent.pointerMove(img, { clientX: 80, clientY: 80, pointerId: 1 });
    expect(img.style.transform).toContain('translate(0px, 0px)');
  });

  // A call and its own result are ONE event, not two rows (User: "tool call
  // appears twice — once as the invocation and once as the result").
  it('folds a tool call and its own result into a single row (spec/14)', () => {
    seedChat('c-tool-paired', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'Read',
        callId: 'call-1',
        toolArgs: { file_path: 'src/poll.ts' },
      },
      {
        seq: 2,
        kind: 'tool_result',
        tool: 'Read',
        callId: 'call-1',
        toolResult: { content: [{ type: 'text', text: 'export const poll = 1;' }] },
      },
    ]);
    renderChat('c-tool-paired');
    // Exactly ONE row, and it is the call's — no second "Read →" line.
    expect(screen.getAllByTestId('tool-call')).toHaveLength(1);
    expect(screen.queryByTestId('tool-result')).not.toBeInTheDocument();
    // Collapsed by default; the result lives inside the same disclosure.
    expect(screen.getByTestId('tool-call').getAttribute('data-open')).toBe('false');
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    expect(screen.getByTestId('tool-call-result').textContent).toContain('export const poll = 1;');
  });

  // Pairing is by callId, so a result with no call to join must not be
  // swallowed into the call beside it — it still gets its own row.
  it('does not fold a tool result that has no call of its own', () => {
    seedChat('c-tool-unpaired', [
      { seq: 1, kind: 'tool_call', tool: 'Read', callId: 'a', toolArgs: { file_path: 'x' } },
      { seq: 2, kind: 'tool_result', tool: 'Bash', toolResult: { code: 0 } },
    ]);
    renderChat('c-tool-unpaired');
    expect(screen.getByTestId('tool-call')).toBeInTheDocument();
    expect(screen.getByTestId('tool-result')).toBeInTheDocument();
  });

  // A running call has no result yet — it must still render on its own.
  it('renders a tool call with no result yet as a plain row', () => {
    seedChat('c-tool-pending', [
      { seq: 1, kind: 'tool_call', tool: 'Read', callId: 'a', toolArgs: { file_path: 'x' } },
    ]);
    renderChat('c-tool-pending');
    expect(screen.getByTestId('tool-call').textContent).toContain('Read x');
    expect(screen.queryByTestId('tool-call-result')).not.toBeInTheDocument();
  });

  // An array's positions are not field names. Labelling them printed a literal
  // "0:" above every element — most visibly under a Read image result, whose
  // payload is the two-element content array [text, image] (User: "0: artifact").
  it("does not label a content array's elements with their indices", () => {
    seedChat('c-tool-noindex', [
      {
        seq: 1,
        kind: 'tool_result',
        tool: 'Read',
        toolResult: {
          content: [
            { type: 'text', text: 'artifact' },
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: 'ZmFrZS1wbmc=' },
            },
          ],
        },
      },
    ]);
    renderChat('c-tool-noindex');
    fireEvent.click(screen.getByTestId('tool-result-summary'));
    const detail = screen.getByTestId('tool-result-detail');
    // The index keys are gone entirely — no <dt> renders "0" or "1".
    const keys = Array.from(detail.querySelectorAll('.tool-field-key')).map((k) => k.textContent);
    expect(keys).not.toContain('0');
    expect(keys).not.toContain('1');
    // The content itself still renders: the text, and the image as a picture.
    expect(detail.textContent).toContain('artifact');
    expect(screen.getByTestId('tool-field-image')).toBeInTheDocument();
  });

  // Object keys are real field names and must keep their labels.
  it('still labels object fields with their keys', () => {
    seedChat('c-tool-objkeys', [
      { seq: 1, kind: 'tool_result', tool: 'Bash', toolResult: { stdout: 'ok' } },
    ]);
    renderChat('c-tool-objkeys');
    fireEvent.click(screen.getByTestId('tool-result-summary'));
    const keys = Array.from(
      screen.getByTestId('tool-result-detail').querySelectorAll('.tool-field-key'),
    ).map((k) => k.textContent);
    expect(keys).toContain('stdout');
  });

  // spec/14 § Viewing files — view_file exists to SHOW a file, so the row is
  // the file, not a disclosure that has to be opened first. A page has no
  // lightbox equivalent, so it stays a sandboxed iframe with an expand control.
  it('renders a view_file html result inline as a sandboxed frame', () => {
    seedChat('c-view-file', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'view_file',
        callId: 'v1',
        toolArgs: { file_path: 'plants.html' },
      },
      {
        seq: 2,
        kind: 'tool_result',
        tool: 'view_file',
        callId: 'v1',
        toolResult: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                kind: 'html',
                url: '/api/chats/c-view-file/artifact/abc123',
                name: 'plants.html',
              }),
            },
          ],
        },
      },
    ]);
    renderChat('c-view-file');
    const card = screen.getByTestId('view-file');
    expect(card.getAttribute('data-kind')).toBe('html');
    const frame = screen.getByTestId('view-file-frame');
    expect(frame.getAttribute('src')).toBe('/api/chats/c-view-file/artifact/abc123');
    // Sandboxed WITHOUT allow-same-origin: agent-named content can never reach
    // the SPA's stored credential.
    expect(frame.getAttribute('sandbox')).toBe(
      'allow-scripts allow-popups allow-popups-to-escape-sandbox',
    );
    // Expands to a bigger frame rather than opening a lightbox.
    expect(card.getAttribute('data-expanded')).toBe('false');
    fireEvent.click(screen.getByTestId('view-file-expand'));
    expect(screen.getByTestId('view-file').getAttribute('data-expanded')).toBe('true');
  });

  it('renders a view_file audio result as an inline audio player', () => {
    seedChat('c-view-audio', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'view_file',
        callId: 'a1',
        toolArgs: { file_path: 'clip.mp3' },
      },
      {
        seq: 2,
        kind: 'tool_result',
        tool: 'view_file',
        callId: 'a1',
        toolResult: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                kind: 'audio',
                url: '/api/chats/c-view-audio/artifact/aud123',
                name: 'clip.mp3',
              }),
            },
          ],
        },
      },
    ]);
    renderChat('c-view-audio');
    expect(screen.getByTestId('view-file').getAttribute('data-kind')).toBe('audio');
    const player = screen.getByTestId('view-file-audio');
    expect(player.tagName).toBe('AUDIO');
    expect(player.getAttribute('src')).toBe('/api/chats/c-view-audio/artifact/aud123');
    expect(player.hasAttribute('controls')).toBe(true);
    expect(screen.getByTestId('view-file-download').getAttribute('download')).toBe('clip.mp3');
  });

  it('renders a view_file video result as an inline player', () => {
    seedChat('c-view-video', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'view_file',
        callId: 'v1',
        toolArgs: { file_path: 'clip.mp4' },
      },
      {
        seq: 2,
        kind: 'tool_result',
        tool: 'view_file',
        callId: 'v1',
        toolResult: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                kind: 'video',
                url: '/api/chats/c-view-video/artifact/abc123',
                name: 'clip.mp4',
              }),
            },
          ],
        },
      },
    ]);
    renderChat('c-view-video');
    expect(screen.getByTestId('view-file').getAttribute('data-kind')).toBe('video');
    const video = screen.getByTestId('view-file-video');
    expect(video.getAttribute('src')).toBe('/api/chats/c-view-video/artifact/abc123');
    expect(video.hasAttribute('controls')).toBe(true);
  });

  it('pauses a video and restores its position when the chat is left and reopened', () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const msgs = [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'view_file',
        callId: 'v1',
        toolArgs: { file_path: 'a.mp4' },
        at: 0,
      },
      {
        seq: 2,
        kind: 'tool_result',
        tool: 'view_file',
        callId: 'v1',
        toolResult: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                kind: 'video',
                url: '/api/chats/c-vpos/artifact/pos1',
                name: 'a.mp4',
              }),
            },
          ],
        },
        at: 1,
      },
    ];
    seedChat('c-vpos', msgs as Parameters<typeof seedChat>[1]);
    const first = renderChat('c-vpos');
    const v1 = screen.getByTestId('view-file-video') as HTMLVideoElement;
    v1.currentTime = 42;
    first.unmount();
    expect(pause).toHaveBeenCalled();
    renderChat('c-vpos');
    const v2 = screen.getByTestId('view-file-video') as HTMLVideoElement;
    Object.defineProperty(v2, 'readyState', { value: 1, configurable: true });
    v2.dispatchEvent(new Event('loadedmetadata'));
    expect(v2.currentTime).toBe(42);
    pause.mockRestore();
  });

  function seedFileCard(id: string, ack: Record<string, unknown>): void {
    seedChat(id, [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'view_file',
        callId: 'v1',
        toolArgs: { file_path: 'minutes.docx' },
      },
      {
        seq: 2,
        kind: 'tool_result',
        tool: 'view_file',
        callId: 'v1',
        toolResult: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: true,
              kind: 'file',
              url: `/api/chats/${id}/artifact/aaa`,
              name: 'minutes.docx',
              size: 2048,
              ...ack,
            }),
          },
        ],
      },
    ]);
  }

  it('shows a file card with an inline preview, and no open buttons outside the desktop app', () => {
    seedFileCard('c-file-prev', {
      previewUrl: '/api/chats/c-file-prev/artifact/bbb',
      absPath: '/home/u/chat/minutes.docx',
    });
    renderChat('c-file-prev');
    const frame = screen.getByTestId('view-file-preview');
    expect(frame.getAttribute('src')).toBe('/api/chats/c-file-prev/artifact/bbb');
    expect(screen.getByTestId('view-file-download')).toBeInTheDocument();
    expect(screen.queryByTestId('view-file-open-file')).not.toBeInTheDocument();
    expect(screen.queryByTestId('view-file-open-folder')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('view-file-preview-toggle'));
    expect(screen.getByTestId('view-file-preview').className).toContain('expanded');
  });

  it('opens a file inside the chat folder in a tab, and offers nothing for one outside it', () => {
    const open = vi.spyOn(useUiStore.getState(), 'openFileInBrowser').mockImplementation(() => {});
    try {
      seedFileCard('c-file-tab', { absPath: 'foo/docs/spec.md', name: 'spec.md' });
      renderChat('c-file-tab');
      fireEvent.click(screen.getByTestId('view-file-open-tab'));
      expect(open).toHaveBeenCalledWith(
        { chatId: 'c-file-tab', path: 'docs/spec.md', name: 'spec.md' },
        { placement: 'tab' },
      );
    } finally {
      open.mockRestore();
    }
  });

  it('has no open-in-tab for a file outside the chat folder', () => {
    seedFileCard('c-file-out', { absPath: '/tmp/spec.md', name: 'spec.md' });
    renderChat('c-file-out');
    expect(screen.queryByTestId('view-file-open-tab')).not.toBeInTheDocument();
  });

  it('says why there is no preview', () => {
    seedFileCard('c-file-noprev', { previewError: 'corrupt zip' });
    renderChat('c-file-noprev');
    expect(screen.getByTestId('view-file-preview-error').textContent).toContain('corrupt zip');
    expect(screen.queryByTestId('view-file-preview')).not.toBeInTheDocument();
  });

  it("offers open file and open folder when this Mac's own host owns the chat", async () => {
    const openPath = vi.fn().mockResolvedValue(undefined);
    (window as unknown as { patch: unknown }).patch = {
      openPath,
      localHost: { status: async () => ({ installed: true, hostId: 'd1' }) },
    };
    try {
      seedFileCard('c-file-open', { absPath: '/home/u/chat/minutes.docx' });
      renderChat('c-file-open');
      fireEvent.click(await screen.findByTestId('view-file-open-file'));
      fireEvent.click(screen.getByTestId('view-file-open-folder'));
      expect(openPath).toHaveBeenNthCalledWith(1, '/home/u/chat/minutes.docx', 'file');
      expect(openPath).toHaveBeenNthCalledWith(2, '/home/u/chat/minutes.docx', 'folder');
    } finally {
      delete (window as unknown as { patch?: unknown }).patch;
    }
  });

  it('offers show-in-folder on an image preview too', async () => {
    const openPath = vi.fn().mockResolvedValue(undefined);
    (window as unknown as { patch: unknown }).patch = {
      openPath,
      localHost: { status: async () => ({ installed: true, hostId: 'd1' }) },
    };
    try {
      seedFileCard('c-img-open', {
        kind: 'image',
        name: 'shot.png',
        absPath: '/home/u/chat/shot.png',
      });
      renderChat('c-img-open');
      fireEvent.click(await screen.findByTestId('view-file-open-folder'));
      expect(openPath).toHaveBeenCalledWith('/home/u/chat/shot.png', 'folder');
    } finally {
      delete (window as unknown as { patch?: unknown }).patch;
    }
  });

  it('disables open and reveal with a plain message when the file is gone', async () => {
    const openPath = vi
      .fn()
      .mockRejectedValue(new Error('open-path: /home/u/chat/gone.md no longer exists'));
    (window as unknown as { patch: unknown }).patch = {
      openPath,
      localHost: { status: async () => ({ installed: true, hostId: 'd1' }) },
    };
    try {
      seedFileCard('c-file-gone', { absPath: '/home/u/chat/gone.md' });
      renderChat('c-file-gone');
      fireEvent.click(await screen.findByTestId('view-file-open-file'));
      const err = await screen.findByTestId('view-file-open-error');
      expect(err.textContent).not.toContain('open-path');
      expect(err.textContent).toContain('moved or deleted');
      expect(screen.getByTestId('view-file-open-file')).toBeDisabled();
      expect(screen.getByTestId('view-file-open-folder')).toBeDisabled();
      expect(screen.getByTestId('view-file-download')).toBeInTheDocument();
    } finally {
      delete (window as unknown as { patch?: unknown }).patch;
    }
  });

  it('hides open buttons when the chat lives on another host', async () => {
    (window as unknown as { patch: unknown }).patch = {
      openPath: vi.fn(),
      localHost: { status: async () => ({ installed: true, hostId: 'other' }) },
    };
    try {
      seedFileCard('c-file-remote', { absPath: '/srv/chat/minutes.docx' });
      renderChat('c-file-remote');
      await new Promise((r) => setTimeout(r, 30));
      expect(screen.queryByTestId('view-file-open-file')).not.toBeInTheDocument();
    } finally {
      delete (window as unknown as { patch?: unknown }).patch;
    }
  });

  function seedLinkCard(id: string, ack: Record<string, unknown>): void {
    seedChat(id, [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'link_file',
        callId: 'l1',
        toolArgs: { file_path: '/home/u/Documents/plan.xlsx' },
      },
      {
        seq: 2,
        kind: 'tool_result',
        tool: 'link_file',
        callId: 'l1',
        toolResult: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: true,
              linked: true,
              kind: 'link',
              name: 'plan.xlsx',
              absPath: '/home/u/Documents/plan.xlsx',
              isDirectory: false,
              size: 4096,
              ...ack,
            }),
          },
        ],
      },
    ]);
  }

  it('shows a link_file card with the path and no open buttons outside the desktop app', () => {
    seedLinkCard('c-link-plain', {});
    renderChat('c-link-plain');
    expect(screen.getByTestId('link-file-name').textContent).toBe('plan.xlsx');
    expect(screen.getByTestId('link-file-path').textContent).toBe('/home/u/Documents/plan.xlsx');
    expect(screen.queryByTestId('link-file-open')).not.toBeInTheDocument();
    expect(screen.queryByTestId('link-file-reveal')).not.toBeInTheDocument();
  });

  it('opens a link_file path in the host editor tab from the card', () => {
    seedLinkCard('c-link-editor', {});
    useChatStore.setState((st) => ({
      chats: { ...st.chats, 'c-link-editor': { ...st.chats['c-link-editor']!, hostId: 'h1' } },
    }));
    renderChat('c-link-editor');
    fireEvent.click(screen.getByTestId('link-file-editor'));
    const hb = useUiStore.getState().hostBrowse;
    expect(hb.hostId).toBe('h1');
    expect(hb.path).toBe('/home/u/Documents');
    expect(hb.openFile).toEqual({ name: 'plan.xlsx', path: '/home/u/Documents/plan.xlsx' });
  });

  it('shows the link_file card when it follows other tool calls, not folded into their run', () => {
    seedChat('c-link-batch', [
      { seq: 1, kind: 'tool_call', tool: 'Bash', callId: 'b1', toolArgs: { command: 'ls' } },
      { seq: 2, kind: 'tool_result', tool: 'Bash', callId: 'b1', toolResult: 'a' },
      {
        seq: 3,
        kind: 'tool_call',
        tool: 'Bash',
        callId: 'b2',
        toolArgs: { command: 'pwd' },
      },
      { seq: 4, kind: 'tool_result', tool: 'Bash', callId: 'b2', toolResult: 'b' },
      {
        seq: 5,
        kind: 'tool_call',
        tool: 'mcp__patch__link_file',
        callId: 'l1',
        toolArgs: { file_path: '/home/u/plan.xlsx' },
      },
      {
        seq: 6,
        kind: 'tool_result',
        tool: 'mcp__patch__link_file',
        callId: 'l1',
        toolResult: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: true,
              linked: true,
              kind: 'link',
              name: 'plan.xlsx',
              absPath: '/home/u/plan.xlsx',
              isDirectory: false,
            }),
          },
        ],
      },
    ]);
    renderChat('c-link-batch');
    expect(screen.getByTestId('link-file-name').textContent).toBe('plan.xlsx');
  });

  it('shows an inline preview frame on a link_file card when the ack has previewUrl', () => {
    seedLinkCard('c-link-preview', { previewUrl: '/api/chats/c/artifact/a' });
    renderChat('c-link-preview');
    expect(screen.getByTestId('link-file-preview').getAttribute('src')).toBe(
      '/api/chats/c/artifact/a',
    );
    expect(screen.getByTestId('link-file-preview-toggle')).toBeInTheDocument();
  });

  it('says why a link_file card has no preview', () => {
    seedLinkCard('c-link-nopreview', { previewError: 'boom' });
    renderChat('c-link-nopreview');
    expect(screen.getByTestId('link-file-preview-error').textContent).toContain('boom');
    expect(screen.queryByTestId('link-file-preview')).not.toBeInTheDocument();
  });

  it("opens or reveals a link_file when this Mac's own host owns the chat", async () => {
    const openPath = vi.fn().mockResolvedValue(undefined);
    (window as unknown as { patch: unknown }).patch = {
      openPath,
      localHost: { status: async () => ({ installed: true, hostId: 'd1' }) },
    };
    try {
      seedLinkCard('c-link-open', {});
      renderChat('c-link-open');
      fireEvent.click(await screen.findByTestId('link-file-open'));
      fireEvent.click(screen.getByTestId('link-file-reveal'));
      expect(openPath).toHaveBeenNthCalledWith(1, '/home/u/Documents/plan.xlsx', 'file');
      expect(openPath).toHaveBeenNthCalledWith(2, '/home/u/Documents/plan.xlsx', 'folder');
    } finally {
      delete (window as unknown as { patch?: unknown }).patch;
    }
  });

  it('shows the bridge error on a link_file whose path has gone', async () => {
    (window as unknown as { patch: unknown }).patch = {
      openPath: vi.fn().mockRejectedValue(new Error('open-path: gone')),
      localHost: { status: async () => ({ installed: true, hostId: 'd1' }) },
    };
    try {
      seedLinkCard('c-link-gone', {});
      renderChat('c-link-gone');
      fireEvent.click(await screen.findByTestId('link-file-open'));
      expect((await screen.findByTestId('link-file-open-error')).textContent).toContain('gone');
    } finally {
      delete (window as unknown as { patch?: unknown }).patch;
    }
  });

  it('offers no reveal button on a linked folder, and hides open on another host', async () => {
    (window as unknown as { patch: unknown }).patch = {
      openPath: vi.fn(),
      localHost: { status: async () => ({ installed: true, hostId: 'd1' }) },
    };
    try {
      seedLinkCard('c-link-dir', {
        name: 'Documents',
        absPath: '/home/u/Documents',
        isDirectory: true,
        size: undefined,
      });
      renderChat('c-link-dir');
      await screen.findByTestId('link-file-open');
      expect(screen.queryByTestId('link-file-reveal')).not.toBeInTheDocument();
    } finally {
      delete (window as unknown as { patch?: unknown }).patch;
    }
  });

  // spec/14 § Viewing files — a PDF gets the same sandboxed-iframe treatment
  // as an HTML page (not the image/lightbox path), since neither is a
  // lightbox candidate.
  it('renders a view_file pdf result inline as a sandboxed frame', () => {
    seedChat('c-view-file-pdf', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'view_file',
        callId: 'v1',
        toolArgs: { file_path: 'invoice.pdf' },
      },
      {
        seq: 2,
        kind: 'tool_result',
        tool: 'view_file',
        callId: 'v1',
        toolResult: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                kind: 'pdf',
                url: '/api/chats/c-view-file-pdf/artifact/abc123',
                name: 'invoice.pdf',
              }),
            },
          ],
        },
      },
    ]);
    renderChat('c-view-file-pdf');
    const card = screen.getByTestId('view-file');
    expect(card.getAttribute('data-kind')).toBe('pdf');
    const frame = screen.getByTestId('view-file-frame');
    expect(frame.getAttribute('src')).toBe('/api/chats/c-view-file-pdf/artifact/abc123');
    // The PDF viewer cannot run in a sandboxed frame.
    expect(frame.hasAttribute('sandbox')).toBe(false);
    expect(screen.queryByTestId('view-file-image')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('view-file-expand'));
    expect(screen.getByTestId('view-file').getAttribute('data-expanded')).toBe('true');
  });

  // spec/14 § Viewing files — an image `view_file` result renders as an actual
  // picture, click-to-open in the same full-screen lightbox as any other
  // inline image, not a sandboxed iframe.
  it('renders a view_file image result as a picture that opens the lightbox', () => {
    seedChat('c-view-file-img', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'view_file',
        callId: 'v1',
        toolArgs: { file_path: 'shot.png' },
      },
      {
        seq: 2,
        kind: 'tool_result',
        tool: 'view_file',
        callId: 'v1',
        toolResult: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                kind: 'image',
                url: '/api/chats/c-view-file-img/artifact/abc123',
                name: 'shot.png',
              }),
            },
          ],
        },
      },
    ]);
    renderChat('c-view-file-img');
    const card = screen.getByTestId('view-file');
    expect(card.getAttribute('data-kind')).toBe('image');
    // No iframe for an image — no expand-height toggle either, the lightbox
    // is the way to see it full-size.
    expect(screen.queryByTestId('view-file-frame')).not.toBeInTheDocument();
    expect(screen.queryByTestId('view-file-expand')).not.toBeInTheDocument();
    const picture = screen.getByTestId('view-file-image');
    expect(picture.querySelector('img')?.getAttribute('src')).toBe(
      '/api/chats/c-view-file-img/artifact/abc123?w=960',
    );
    expect(screen.queryByTestId('image-lightbox')).not.toBeInTheDocument();
    fireEvent.click(picture);
    const lightbox = screen.getByTestId('image-lightbox');
    expect(lightbox).toBeInTheDocument();
    expect(lightbox.querySelector('img')?.getAttribute('src')).toBe(
      '/api/chats/c-view-file-img/artifact/abc123',
    );
  });

  it('copies a view_file image straight from the card', async () => {
    const copy = vi.spyOn(copyImage, 'copyImageToClipboard').mockResolvedValue();
    seedChat('c-view-file-copy', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'view_file',
        callId: 'v1',
        toolArgs: { file_path: 'shot.png' },
      },
      {
        seq: 2,
        kind: 'tool_result',
        tool: 'view_file',
        callId: 'v1',
        toolResult: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                kind: 'image',
                url: '/api/chats/c-view-file-copy/artifact/abc123',
                name: 'shot.png',
              }),
            },
          ],
        },
      },
    ]);
    renderChat('c-view-file-copy');
    fireEvent.click(screen.getByTestId('copy-image'));
    await waitFor(() =>
      expect(copy).toHaveBeenCalledWith('/api/chats/c-view-file-copy/artifact/abc123'),
    );
    expect(screen.queryByTestId('image-lightbox')).not.toBeInTheDocument();
  });

  // The regression this exists to stop: agents batch their calls, so a
  // view_file almost always lands beside other tool calls. Folded into a run it
  // renders as a line of text and the picture is only mounted if the reader
  // expands it — which is the whole point of the tool, lost.
  it('keeps a view_file out of a collapsed tool run, next to other calls', () => {
    seedChat('c-view-grouped', [
      { seq: 1, kind: 'tool_call', tool: 'Bash', callId: 'b1', toolArgs: { command: 'ls' } },
      {
        seq: 2,
        kind: 'tool_result',
        tool: 'Bash',
        callId: 'b1',
        toolResult: { stdout: '' },
      },
      {
        seq: 3,
        kind: 'tool_call',
        tool: 'mcp__patch__view_file',
        callId: 'v1',
        toolArgs: { file_path: 'shot.png' },
      },
      {
        seq: 4,
        kind: 'tool_result',
        tool: 'mcp__patch__view_file',
        callId: 'v1',
        toolResult: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: true,
                kind: 'image',
                url: '/api/chats/c-view-grouped/artifact/abc123',
                name: 'shot.png',
              }),
            },
          ],
        },
      },
      {
        seq: 5,
        kind: 'tool_call',
        tool: 'Bash',
        callId: 'b2',
        toolArgs: { command: 'pwd' },
      },
      {
        seq: 6,
        kind: 'tool_result',
        tool: 'Bash',
        callId: 'b2',
        toolResult: { stdout: '/' },
      },
    ]);
    renderChat('c-view-grouped');
    // Shown without anything being expanded first.
    const picture = screen.getByTestId('view-file-image');
    expect(picture.querySelector('img')?.getAttribute('src')).toBe(
      '/api/chats/c-view-grouped/artifact/abc123?w=960',
    );
    // And it is not inside a run's collapsed detail.
    for (const group of screen.queryAllByTestId('tool-group')) {
      expect(group.contains(picture)).toBe(false);
    }
  });

  // The shape a real batch has: every call, THEN every result. No call is next
  // to its own result, which is what defeated the first fix — the row rendered
  // separately but stayed a collapsed disclosure, because pairing only looked at
  // the entry immediately after the call.
  //
  // Fed the payload a REAL chat delivers — the bare content-block array (see the
  // bare-array test below), and `kind: 'html'`, because that combination is what
  // was reported broken in production: a `.html` one-pager viewed alongside a
  // `Bash` call. The envelope-shaped batch this test used to feed passed
  // throughout, which is exactly why the regression stayed invisible.
  it('renders a view_file batched with other calls, results arriving after them all', () => {
    seedChat('c-view-batch', [
      { seq: 1, kind: 'tool_call', tool: 'Bash', callId: 'b1', toolArgs: { command: 'ls' } },
      {
        seq: 2,
        kind: 'tool_call',
        tool: 'mcp__patch__view_file',
        callId: 'v1',
        toolArgs: { file_path: 'projects/dog-safety/poisons-one-pager.html' },
      },
      {
        seq: 3,
        kind: 'tool_call',
        tool: 'Bash',
        callId: 'b2',
        toolArgs: { command: 'pwd' },
      },
      {
        seq: 4,
        kind: 'tool_result',
        tool: 'Bash',
        callId: 'b1',
        toolResult: { stdout: '' },
      },
      {
        seq: 5,
        kind: 'tool_result',
        tool: 'mcp__patch__view_file',
        callId: 'v1',
        toolResult: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: true,
              shown: true,
              kind: 'html',
              url: '/api/chats/c-view-batch/artifact/abc123',
              name: 'poisons-one-pager.html',
              path: 'projects/dog-safety/poisons-one-pager.html',
            }),
          },
        ],
      },
      {
        seq: 6,
        kind: 'tool_result',
        tool: 'Bash',
        callId: 'b2',
        toolResult: { stdout: '/' },
      },
    ]);
    renderChat('c-view-batch');
    const frame = screen.getByTestId('view-file-frame');
    expect(frame.getAttribute('src')).toBe('/api/chats/c-view-batch/artifact/abc123');
    expect(screen.getByTestId('view-file').getAttribute('data-kind')).toBe('html');
    for (const group of screen.queryAllByTestId('tool-group')) {
      expect(group.contains(frame)).toBe(false);
    }
    // The result was consumed by the file's row, so it is not also a row of its
    // own — one call, one thing on screen.
    expect(screen.queryAllByTestId('view-file')).toHaveLength(1);
  });

  // The shape a LIVE chat actually delivers: `chatRunner.ts` puts the SDK
  // block's own `content` on `ChatToolResultEvent.result`, so a surface gets
  // the content-block array with no `{ content }` wrapper around it. Every
  // other test here feeds the envelope, which is why this regressed unseen.
  it('renders view_file when the result is the bare content-block array', () => {
    seedChat('c-view-bare', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'mcp__patch__view_file',
        callId: 'v1',
        toolArgs: { file_path: 'map-b.jpg' },
      },
      {
        seq: 2,
        kind: 'tool_result',
        tool: 'mcp__patch__view_file',
        callId: 'v1',
        toolResult: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: true,
              shown: true,
              kind: 'image',
              url: '/api/chats/c-view-bare/artifact/17f6de',
              name: 'map-b.jpg',
              path: 'map-b.jpg',
            }),
          },
        ],
      },
    ]);
    renderChat('c-view-bare');
    const card = screen.getByTestId('view-file');
    expect(card.getAttribute('data-kind')).toBe('image');
    expect(screen.getByTestId('view-file-image').querySelector('img')?.getAttribute('src')).toBe(
      '/api/chats/c-view-bare/artifact/17f6de?w=960',
    );
    // It replaces the tool row rather than sitting beside it.
    expect(screen.queryByTestId('tool-call-summary')).not.toBeInTheDocument();
  });

  // No fallback: a malformed/failed view_file result must NOT silently render
  // an empty frame — it falls back to the ordinary tool row so the error shows.
  it('renders a failed view_file as an ordinary tool row, not an empty frame', () => {
    seedChat('c-view-file-err', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'view_file',
        callId: 'v1',
        toolArgs: { file_path: 'notes.txt' },
      },
      {
        seq: 2,
        kind: 'tool_result',
        tool: 'view_file',
        callId: 'v1',
        toolResult: { error: 'invalid_input', message: 'view_file shows images and .html' },
      },
    ]);
    renderChat('c-view-file-err');
    expect(screen.queryByTestId('view-file')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    expect(screen.getByTestId('tool-call-result').textContent).toContain('invalid_input');
  });

  it('renders a tool_result entry collapsed with a JSON detail on expand', () => {
    seedChat('c-tool-result', [
      { seq: 1, kind: 'tool_result', tool: 'Bash', toolResult: { code: 0, stdout: 'ok' } },
    ]);
    renderChat('c-tool-result');
    const tr = screen.getByTestId('tool-result');
    expect(tr.getAttribute('data-open')).toBe('false');
    fireEvent.click(screen.getByTestId('tool-result-summary'));
    expect(screen.getByTestId('tool-result-detail').textContent).toContain('stdout');
  });

  // spec/14 § Context compression — one quiet line, not a message bubble, with
  // the same disclosure a tool call uses.
  it('renders a compaction as a collapsed one-line disclosure rather than a message', () => {
    seedChat('c-compact', [
      {
        seq: 1,
        kind: 'compaction',
        content: 'Context compressed · 168k → 42k',
        compaction: { trigger: 'auto', preTokens: 168165, postTokens: 42118, durationMs: 3200 },
      },
    ]);
    renderChat('c-compact');
    const row = screen.getByTestId('compaction');
    expect(row.getAttribute('data-open')).toBe('false');
    expect(screen.getByTestId('compaction-summary').textContent).toContain(
      'Context compressed · 168k → 42k',
    );
    // Transcript furniture: no bubble, no role header.
    expect(document.querySelector('.msg')).toBeNull();
    // Collapsed means collapsed — the figures are not on screen yet.
    expect(screen.queryByTestId('compaction-detail')).toBeNull();
  });

  it('reveals the exact figures on expand', () => {
    seedChat('c-compact-open', [
      {
        seq: 1,
        kind: 'compaction',
        content: 'Context compressed · 168k → 42k',
        compaction: { trigger: 'auto', preTokens: 168165, postTokens: 42118, durationMs: 3200 },
      },
    ]);
    renderChat('c-compact-open');
    fireEvent.click(screen.getByTestId('compaction-summary'));
    const detail = screen.getByTestId('compaction-detail').textContent ?? '';
    expect(detail).toContain('Automatic');
    expect(detail).toContain('168,165');
    expect(detail).toContain('42,118');
    expect(detail).toContain('3.2s');
    expect(screen.getByTestId('compaction').getAttribute('data-open')).toBe('true');
  });

  it('omits the counts the SDK never reported instead of showing zeroes', () => {
    // The shape every real compaction boundary actually has.
    seedChat('c-compact-partial', [
      {
        seq: 1,
        kind: 'compaction',
        content: 'Context compressed · from 168k',
        compaction: { trigger: 'manual', preTokens: 168165 },
      },
    ]);
    renderChat('c-compact-partial');
    fireEvent.click(screen.getByTestId('compaction-summary'));
    const detail = screen.getByTestId('compaction-detail').textContent ?? '';
    expect(detail).toContain('Manual');
    expect(detail).toContain('168,165');
    expect(detail).not.toContain('After');
    expect(detail).not.toContain('Took');
  });

  // spec/08 § Action, spec/14 § Automations — a job's raw trigger prompt/
  // payload is the first user turn of a job-spawned chat, not something the user
  // typed. It should read like transcript furniture (same disclosure as a
  // compaction boundary), not a plain user bubble.
  describe('job trigger turn (spec/08 § Action)', () => {
    it('renders the first user turn of a job-spawned chat as a collapsed disclosure, not a message bubble', () => {
      seedChat(
        'c-job-trigger',
        [
          {
            seq: 0,
            kind: 'message',
            role: 'user',
            content: '{"route":"36","etaMinutes":4}',
          },
          {
            seq: 1,
            kind: 'message',
            role: 'assistant',
            content: 'The 36 is 4 minutes out.',
          },
        ],
        { jobId: 'job_bus_watch' },
      );
      renderChat('c-job-trigger');
      const row = screen.getByTestId('job-trigger');
      expect(row.getAttribute('data-open')).toBe('false');
      expect(screen.getByTestId('job-trigger-summary').textContent).toContain('Job fired');
      // Transcript furniture: no user bubble for the trigger turn.
      expect(document.querySelector('.msg-user')).toBeNull();
      // The assistant reply still renders normally.
      expect(screen.getByText('The 36 is 4 minutes out.')).toBeInTheDocument();
    });

    it('reveals the raw trigger content on expand', () => {
      seedChat(
        'c-job-trigger-open',
        [
          {
            seq: 0,
            kind: 'message',
            role: 'user',
            content: '{"route":"36","etaMinutes":4}',
          },
        ],
        { jobId: 'job_bus_watch' },
      );
      renderChat('c-job-trigger-open');
      fireEvent.click(screen.getByTestId('job-trigger-summary'));
      expect(screen.getByTestId('job-trigger-detail').textContent).toContain(
        '{"route":"36","etaMinutes":4}',
      );
      expect(screen.getByTestId('job-trigger').getAttribute('data-open')).toBe('true');
    });

    it('does NOT flag a later user turn that is a genuine reply, not a job fire', () => {
      seedChat(
        'c-job-trigger-followup',
        [
          { seq: 0, kind: 'message', role: 'user', content: 'the trigger payload' },
          { seq: 1, kind: 'message', role: 'assistant', content: 'ack' },
          { seq: 2, kind: 'message', role: 'user', content: 'thanks, keep watching' },
        ],
        { jobId: 'job_bus_watch' },
      );
      renderChat('c-job-trigger-followup');
      expect(screen.getAllByTestId('job-trigger')).toHaveLength(1);
      expect(screen.getByText('thanks, keep watching')).toBeInTheDocument();
    });

    // spec/08 § Action, spec/14 § Job trigger turn — a `continue`/`message`
    // action's LATER fire into the chat (a Todoist item re-triggering, say)
    // carries its own `jobTrigger` flag, set by the host from that turn's
    // `chat.input.source.kind === 'job'`, regardless of its position in the
    // chat — unlike the `spawn` case, which only the unambiguous first turn
    // can be inferred for.
    it('DOES flag a later user turn that carries its own jobTrigger flag', () => {
      seedChat(
        'c-job-trigger-later-fire',
        [
          { seq: 0, kind: 'message', role: 'user', content: 'the trigger payload' },
          { seq: 1, kind: 'message', role: 'assistant', content: 'ack' },
          {
            seq: 2,
            kind: 'message',
            role: 'user',
            content: '{"route":"36","etaMinutes":4}',
            jobTrigger: true,
          },
        ],
        { jobId: 'job_bus_watch' },
      );
      renderChat('c-job-trigger-later-fire');
      expect(screen.getAllByTestId('job-trigger')).toHaveLength(2);
      expect(document.querySelector('.msg-user')).toBeNull();
    });

    it('flags a jobTrigger turn even in a chat with no jobId — a `message` action can fire into any chat', () => {
      seedChat('c-job-trigger-no-jobid', [
        { seq: 0, kind: 'message', role: 'user', content: 'just a normal chat' },
        {
          seq: 1,
          kind: 'message',
          role: 'user',
          content: 'a job message-action fire',
          jobTrigger: true,
        },
      ]);
      renderChat('c-job-trigger-no-jobid');
      expect(screen.getByText('just a normal chat')).toBeInTheDocument();
      expect(screen.getByTestId('job-trigger')).toBeInTheDocument();
    });

    it('shows a Pad delivery as system input named after the Pad, not a user bubble', () => {
      seedChat('c-pad-input', [
        {
          seq: 0,
          kind: 'message',
          role: 'user',
          content: '[Pad] The user sent 2 changes on "Settings" (pad id: settings)\n\n1. Moved h1',
          jobTrigger: true,
        },
      ]);
      renderChat('c-pad-input');
      expect(screen.getByTestId('job-trigger-summary').textContent).toContain(
        '[Pad] The user sent 2 changes on "Settings" (pad id: settings)',
      );
      expect(document.querySelector('.msg-user')).toBeNull();
    });

    it('shows a host-started (machine origin) user turn as system input, not a user bubble', () => {
      seedChat('c-host-input', [
        { seq: 0, kind: 'message', role: 'user', content: 'typed by Tom' },
        { seq: 1, kind: 'message', role: 'user', content: 'wake tick', origin: 'machine' },
      ]);
      renderChat('c-host-input');
      expect(screen.getByTestId('job-trigger-summary').textContent).toContain('Automated message');
      expect(screen.getByText('typed by Tom')).toBeInTheDocument();
      expect(document.querySelectorAll('.msg-user')).toHaveLength(1);
    });

    it('does NOT flag the first user turn of a chat with no jobId', () => {
      seedChat('c-no-job', [
        { seq: 0, kind: 'message', role: 'user', content: 'just a normal chat' },
      ]);
      renderChat('c-no-job');
      expect(screen.queryByTestId('job-trigger')).toBeNull();
      expect(screen.getByText('just a normal chat')).toBeInTheDocument();
    });
  });

  // spec/20-hooks.md § On the agent's response, spec/14 § Agent-response
  // hooks — a `block` resubmit the host fired is transcript furniture
  // naming the blocking hook(s), not a message the user wrote.
  describe('hook trigger turn (spec/20-hooks.md § On the agent’s response)', () => {
    it('renders a block resubmit as a collapsed disclosure naming the hook, not a message bubble', () => {
      seedChat('c-hook-trigger', [
        { seq: 0, kind: 'message', role: 'user', content: 'do the thing' },
        {
          seq: 1,
          kind: 'message',
          role: 'assistant',
          content: 'here is a secret: sk-abc123',
        },
        {
          seq: 2,
          kind: 'message',
          role: 'user',
          content: '[hook: blocked]\n"no secrets": the reply contains a credential',
          hookTrigger: { hooks: [{ hookId: 'h1', hookName: 'no secrets' }] },
        },
      ]);
      renderChat('c-hook-trigger');
      const row = screen.getByTestId('hook-trigger');
      expect(row.getAttribute('data-open')).toBe('false');
      expect(screen.getByTestId('hook-trigger-summary').textContent).toContain('no secrets');
      // Transcript furniture: the resubmit turn is not a user bubble.
      expect(screen.queryByText(/the reply contains a credential/)).toBeNull();
    });

    it('reveals the hook’s analysis verbatim on expand — the row is what the agent received', () => {
      seedChat('c-hook-trigger-open', [
        {
          seq: 0,
          kind: 'message',
          role: 'user',
          content: '[hook: blocked]\n"no secrets": the reply contains a credential',
          hookTrigger: { hooks: [{ hookId: 'h1', hookName: 'no secrets' }] },
        },
      ]);
      renderChat('c-hook-trigger-open');
      fireEvent.click(screen.getByTestId('hook-trigger-summary'));
      expect(screen.getByTestId('hook-trigger-detail').textContent).toContain(
        'the reply contains a credential',
      );
      expect(screen.getByTestId('hook-trigger').getAttribute('data-open')).toBe('true');
    });

    it('names more than one blocking hook when several fired together', () => {
      seedChat('c-hook-trigger-multi', [
        {
          seq: 0,
          kind: 'message',
          role: 'user',
          content: 'combined analysis',
          hookTrigger: {
            hooks: [
              { hookId: 'h1', hookName: 'no secrets' },
              { hookId: 'h2', hookName: 'tone check' },
            ],
          },
        },
      ]);
      renderChat('c-hook-trigger-multi');
      const summary = screen.getByTestId('hook-trigger-summary').textContent ?? '';
      expect(summary).toContain('no secrets');
      expect(summary).toContain('tone check');
    });

    it('does NOT flag an ordinary turn that carries no hookTrigger', () => {
      seedChat('c-no-hook-trigger', [
        { seq: 0, kind: 'message', role: 'user', content: 'just a normal message' },
      ]);
      renderChat('c-no-hook-trigger');
      expect(screen.queryByTestId('hook-trigger')).toBeNull();
      expect(screen.getByText('just a normal message')).toBeInTheDocument();
    });
  });

  // spec/04 § Goals — a goal starting, being checked, met or ruled impossible is
  // one structured row, drawn the same live and after a reload.
  describe('goal rows (spec/04 § Goals)', () => {
    const event = (
      seq: number,
      rest: Pick<ChatGoalEvent, 'kind'> & Partial<ChatGoalEvent>,
    ): ChatEventEntry => ({
      seq,
      kind: 'goal_event',
      goalEvent: {
        type: 'chat.goal_event',
        chatId: 'c-goal',
        seq,
        index: 0,
        title: 'Ship it',
        done: 1,
        total: 3,
        ...rest,
      },
    });

    it('draws a checked row folded, with what the judge asked and was told when opened', () => {
      seedChat('c-goal', [
        event(0, {
          kind: 'checked',
          ask: { question: 'Did you run the tests?', answer: 'Yes, all green' },
        }),
      ]);
      renderChat('c-goal');
      const row = screen.getByTestId('goal-event');
      expect(row.getAttribute('data-open')).toBe('false');
      expect(screen.getByTestId('goal-event-summary').textContent).toContain(
        'Goal checked · 1 of 3 done',
      );
      fireEvent.click(screen.getByTestId('goal-event-summary'));
      expect(screen.getByTestId('goal-event-question').textContent).toContain(
        'Did you run the tests?',
      );
      expect(screen.getByTestId('goal-event-answer').textContent).toContain('Yes, all green');
    });

    it('a question that has no answer yet says so', () => {
      seedChat('c-goal', [event(0, { kind: 'checked', ask: { question: 'Why?', answer: null } })]);
      renderChat('c-goal');
      fireEvent.click(screen.getByTestId('goal-event-summary'));
      expect(screen.getByTestId('goal-event-answer').textContent).toContain('not yet');
    });

    it('a started row opens to the exact text the agent was told', () => {
      seedChat('c-goal', [event(0, { kind: 'started', told: 'Your goal: ship it by Friday.' })]);
      renderChat('c-goal');
      fireEvent.click(screen.getByTestId('goal-event-summary'));
      expect(screen.getByTestId('goal-event-detail').textContent).toContain(
        'Your goal: ship it by Friday.',
      );
    });

    it('met and impossible rows name the goal and, for impossible, why', () => {
      seedChat('c-goal', [
        event(0, { kind: 'met' }),
        event(1, { kind: 'impossible', reason: 'The API was removed' }),
      ]);
      renderChat('c-goal');
      const labels = screen.getAllByTestId('goal-event-summary').map((n) => n.textContent);
      expect(labels).toEqual([
        expect.stringContaining('Goal met — Ship it'),
        expect.stringContaining('Goal impossible — Ship it'),
      ]);
      fireEvent.click(screen.getAllByTestId('goal-event-summary')[1]!);
      expect(screen.getByTestId('goal-event-detail').textContent).toContain('The API was removed');
    });

    it('the turn that starts a goal is its row; nudge and question turns are not drawn', () => {
      const turn = (seq: number, kind: 'started' | 'continue' | 'question', content: string) =>
        ({
          seq,
          kind: 'message',
          role: 'user',
          content,
          goalTrigger: { kind, reason: 'Ship it' },
        }) as ChatEventEntry;
      seedChat('c-goal', [
        turn(0, 'started', 'Your goal: ship it.'),
        turn(1, 'continue', 'Keep going on the tests.'),
        turn(2, 'question', 'Did you run the tests?'),
      ]);
      renderChat('c-goal');
      expect(screen.getAllByTestId('goal-event')).toHaveLength(1);
      expect(screen.getByTestId('goal-event-summary').textContent).toContain('Goal started');
      fireEvent.click(screen.getByTestId('goal-event-summary'));
      expect(screen.getByTestId('goal-event-detail').textContent).toContain('Your goal: ship it.');
      expect(screen.queryByText('Keep going on the tests.')).toBeNull();
      expect(screen.queryByText('Did you run the tests?')).toBeNull();
    });

    describe('voice hand-off rows (spec/14 § Main chat panel — Hand-off rows)', () => {
      const handoff = {
        seq: 1,
        kind: 'message' as const,
        role: 'user' as const,
        content: 'add milk to the list',
        voiceHandoff: true,
        at: 0,
      };
      const state = (
        chatId: string,
        seq: number,
        rest: Partial<Extract<WireEvent, { type: 'chat.voice_handoff' }>> & {
          state: 'waiting' | 'working' | 'answered' | 'failed';
        },
      ) =>
        act(() =>
          useChatStore.getState().applyEvent({
            type: 'chat.voice_handoff',
            chatId,
            handoffId: 'h1',
            rowSeq: 1,
            request: 'add milk to the list',
            sentAt: 1_000,
            seq,
            ...rest,
          }),
        );

      it('is one collapsed row in the voice gutter, saying it was asked and that it is waiting', () => {
        seedChat('c-ho-wait', [handoff]);
        renderChat('c-ho-wait');
        state('c-ho-wait', 2, { state: 'waiting' });
        const row = screen.getByTestId('voice-handoff');
        expect(row.textContent).toContain('Asked the agent');
        expect(row.textContent).toContain('add milk to the list');
        expect(screen.getByTestId('tool-source').textContent).toBe('Hand-off · waiting');
        expect(row.textContent).not.toContain('Sent to');
        expect(screen.queryByTestId('voice-handoff-body')).toBeNull();
      });

      it('counts how long the agent has been working on it', () => {
        seedChat('c-ho-work', [handoff]);
        renderChat('c-ho-work');
        state('c-ho-work', 2, { state: 'working', startedAt: Date.now() - 24_000 });
        expect(screen.getByTestId('tool-source').textContent).toBe('Hand-off · working 0:24');
      });

      it("holds the agent's answer: drawn inside the opened row, not again in the transcript", () => {
        seedChat('c-ho-done', [
          { seq: 0, kind: 'message', role: 'user', content: 'what is on it', voice: true },
          handoff,
          { seq: 3, kind: 'message', role: 'user', content: 'and eggs', voice: true },
          { seq: 4, kind: 'message', role: 'assistant', content: 'Added milk.' },
        ]);
        renderChat('c-ho-done');
        state('c-ho-done', 2, { state: 'waiting' });
        state('c-ho-done', 5, {
          state: 'answered',
          endedAt: 39_000,
          answer: 'Added milk.',
          answerSeqs: [4],
        });
        expect(screen.getByTestId('tool-source').textContent).toBe('Hand-off · answered in 38s');
        expect(screen.queryByText('Added milk.')).toBeNull();
        // Where it was made: between what was said before and after it.
        const said = screen.getByText('what is on it');
        const row = screen.getByTestId('voice-handoff');
        const after = screen.getByText('and eggs');
        expect(said.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(row.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        fireEvent.click(screen.getByTestId('voice-handoff-summary'));
        const body = screen.getByTestId('voice-handoff-body');
        expect(body.textContent).toContain('Voice');
        expect(body.textContent).toContain('add milk to the list');
        const answer = screen.getByTestId('voice-handoff-answer');
        expect(answer.textContent).toContain('Agent');
        expect(answer.textContent).toContain('Added milk.');
        expect(screen.getAllByText('Added milk.')).toHaveLength(1);
      });

      it('an older state replayed after a newer one changes nothing', () => {
        seedChat('c-ho-replay', [handoff]);
        renderChat('c-ho-replay');
        state('c-ho-replay', 5, { state: 'answered', endedAt: 4_000, answer: 'x', answerSeqs: [] });
        state('c-ho-replay', 2, { state: 'waiting' });
        expect(screen.getByTestId('tool-source').textContent).toBe('Hand-off · answered in 3s');
      });

      it('says when it failed, and why when opened', () => {
        seedChat('c-ho-fail', [handoff]);
        renderChat('c-ho-fail');
        state('c-ho-fail', 2, { state: 'failed', endedAt: 2_000, error: 'the turn ended failed' });
        expect(screen.getByTestId('tool-source').textContent).toBe('Hand-off · failed');
        fireEvent.click(screen.getByTestId('voice-handoff-summary'));
        expect(screen.getByTestId('voice-handoff-error').textContent).toContain(
          'the turn ended failed',
        );
      });

      it("names who sent it when it was not this call's voice agent", () => {
        seedChat('c-ho-from', [handoff]);
        renderChat('c-ho-from');
        state('c-ho-from', 2, { state: 'waiting', from: 'Manager' });
        expect(screen.getByTestId('voice-handoff').textContent).toContain(
          'Manager asked the agent',
        );
      });

      it('a hand-off from before its state was kept still reads as a row, with no state', () => {
        seedChat('c-ho-old', [handoff]);
        renderChat('c-ho-old');
        expect(screen.getByTestId('voice-handoff').textContent).toContain('Asked the agent');
        expect(screen.queryByTestId('voice-handoff-state')).toBeNull();
      });
    });

    it('does NOT flag an ordinary turn that carries no hookTrigger', () => {
      seedChat('c-no-hook-trigger', [
        { seq: 0, kind: 'message', role: 'user', content: 'just a normal message' },
      ]);
      renderChat('c-no-hook-trigger');
      expect(screen.queryByTestId('hook-trigger')).toBeNull();
      expect(screen.getByText('just a normal message')).toBeInTheDocument();
    });
  });

  // spec/04 § Goals — a goal starting, being checked, met or ruled impossible is
  // one structured row, drawn the same live and after a reload.
  describe('goal rows (spec/04 § Goals)', () => {
    const event = (
      seq: number,
      rest: Pick<ChatGoalEvent, 'kind'> & Partial<ChatGoalEvent>,
    ): ChatEventEntry => ({
      seq,
      kind: 'goal_event',
      goalEvent: {
        type: 'chat.goal_event',
        chatId: 'c-goal',
        seq,
        index: 0,
        title: 'Ship it',
        done: 1,
        total: 3,
        ...rest,
      },
    });

    it('draws a checked row folded, with what the judge asked and was told when opened', () => {
      seedChat('c-goal', [
        event(0, {
          kind: 'checked',
          ask: { question: 'Did you run the tests?', answer: 'Yes, all green' },
        }),
      ]);
      renderChat('c-goal');
      const row = screen.getByTestId('goal-event');
      expect(row.getAttribute('data-open')).toBe('false');
      expect(screen.getByTestId('goal-event-summary').textContent).toContain(
        'Goal checked · 1 of 3 done',
      );
      fireEvent.click(screen.getByTestId('goal-event-summary'));
      expect(screen.getByTestId('goal-event-question').textContent).toContain(
        'Did you run the tests?',
      );
      expect(screen.getByTestId('goal-event-answer').textContent).toContain('Yes, all green');
    });

    it('a question that has no answer yet says so', () => {
      seedChat('c-goal', [event(0, { kind: 'checked', ask: { question: 'Why?', answer: null } })]);
      renderChat('c-goal');
      fireEvent.click(screen.getByTestId('goal-event-summary'));
      expect(screen.getByTestId('goal-event-answer').textContent).toContain('not yet');
    });

    it('a started row opens to the exact text the agent was told', () => {
      seedChat('c-goal', [event(0, { kind: 'started', told: 'Your goal: ship it by Friday.' })]);
      renderChat('c-goal');
      fireEvent.click(screen.getByTestId('goal-event-summary'));
      expect(screen.getByTestId('goal-event-detail').textContent).toContain(
        'Your goal: ship it by Friday.',
      );
    });

    it('met and impossible rows name the goal and, for impossible, why', () => {
      seedChat('c-goal', [
        event(0, { kind: 'met' }),
        event(1, { kind: 'impossible', reason: 'The API was removed' }),
      ]);
      renderChat('c-goal');
      const labels = screen.getAllByTestId('goal-event-summary').map((n) => n.textContent);
      expect(labels).toEqual([
        expect.stringContaining('Goal met — Ship it'),
        expect.stringContaining('Goal impossible — Ship it'),
      ]);
      fireEvent.click(screen.getAllByTestId('goal-event-summary')[1]!);
      expect(screen.getByTestId('goal-event-detail').textContent).toContain('The API was removed');
    });

    it('the turn that starts a goal is its row; nudge and question turns are not drawn', () => {
      const turn = (seq: number, kind: 'started' | 'continue' | 'question', content: string) =>
        ({
          seq,
          kind: 'message',
          role: 'user',
          content,
          goalTrigger: { kind, reason: 'Ship it' },
        }) as ChatEventEntry;
      seedChat('c-goal', [
        turn(0, 'started', 'Your goal: ship it.'),
        turn(1, 'continue', 'Keep going on the tests.'),
        turn(2, 'question', 'Did you run the tests?'),
      ]);
      renderChat('c-goal');
      expect(screen.getAllByTestId('goal-event')).toHaveLength(1);
      expect(screen.getByTestId('goal-event-summary').textContent).toContain('Goal started');
      fireEvent.click(screen.getByTestId('goal-event-summary'));
      expect(screen.getByTestId('goal-event-detail').textContent).toContain('Your goal: ship it.');
      expect(screen.queryByText('Keep going on the tests.')).toBeNull();
      expect(screen.queryByText('Did you run the tests?')).toBeNull();
    });

    describe('voice hand-off rows (spec/14 § Main chat panel — Hand-off rows)', () => {
      const handoff = {
        seq: 1,
        kind: 'message' as const,
        role: 'user' as const,
        content: 'add milk to the list',
        voiceHandoff: true,
        at: 0,
      };
      const state = (
        chatId: string,
        seq: number,
        rest: Partial<Extract<WireEvent, { type: 'chat.voice_handoff' }>> & {
          state: 'waiting' | 'working' | 'answered' | 'failed';
        },
      ) =>
        act(() =>
          useChatStore.getState().applyEvent({
            type: 'chat.voice_handoff',
            chatId,
            handoffId: 'h1',
            rowSeq: 1,
            request: 'add milk to the list',
            sentAt: 1_000,
            seq,
            ...rest,
          }),
        );

      it('is one collapsed row in the voice gutter, saying it was asked and that it is waiting', () => {
        seedChat('c-ho-wait', [handoff]);
        renderChat('c-ho-wait');
        state('c-ho-wait', 2, { state: 'waiting' });
        const row = screen.getByTestId('voice-handoff');
        expect(row.textContent).toContain('Asked the agent');
        expect(row.textContent).toContain('add milk to the list');
        expect(screen.getByTestId('tool-source').textContent).toBe('Hand-off · waiting');
        expect(row.textContent).not.toContain('Sent to');
        expect(screen.queryByTestId('voice-handoff-body')).toBeNull();
      });

      it('counts how long the agent has been working on it', () => {
        seedChat('c-ho-work', [handoff]);
        renderChat('c-ho-work');
        state('c-ho-work', 2, { state: 'working', startedAt: Date.now() - 24_000 });
        expect(screen.getByTestId('tool-source').textContent).toBe('Hand-off · working 0:24');
      });

      it("holds the agent's answer: drawn inside the opened row, not again in the transcript", () => {
        seedChat('c-ho-done', [
          { seq: 0, kind: 'message', role: 'user', content: 'what is on it', voice: true },
          handoff,
          { seq: 3, kind: 'message', role: 'user', content: 'and eggs', voice: true },
          { seq: 4, kind: 'message', role: 'assistant', content: 'Added milk.' },
        ]);
        renderChat('c-ho-done');
        state('c-ho-done', 2, { state: 'waiting' });
        state('c-ho-done', 5, {
          state: 'answered',
          endedAt: 39_000,
          answer: 'Added milk.',
          answerSeqs: [4],
        });
        expect(screen.getByTestId('tool-source').textContent).toBe('Hand-off · answered in 38s');
        expect(screen.queryByText('Added milk.')).toBeNull();
        // Where it was made: between what was said before and after it.
        const said = screen.getByText('what is on it');
        const row = screen.getByTestId('voice-handoff');
        const after = screen.getByText('and eggs');
        expect(said.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(row.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        fireEvent.click(screen.getByTestId('voice-handoff-summary'));
        const body = screen.getByTestId('voice-handoff-body');
        expect(body.textContent).toContain('Voice');
        expect(body.textContent).toContain('add milk to the list');
        const answer = screen.getByTestId('voice-handoff-answer');
        expect(answer.textContent).toContain('Agent');
        expect(answer.textContent).toContain('Added milk.');
        expect(screen.getAllByText('Added milk.')).toHaveLength(1);
      });

      it('an older state replayed after a newer one changes nothing', () => {
        seedChat('c-ho-replay', [handoff]);
        renderChat('c-ho-replay');
        state('c-ho-replay', 5, { state: 'answered', endedAt: 4_000, answer: 'x', answerSeqs: [] });
        state('c-ho-replay', 2, { state: 'waiting' });
        expect(screen.getByTestId('tool-source').textContent).toBe('Hand-off · answered in 3s');
      });

      it('says when it failed, and why when opened', () => {
        seedChat('c-ho-fail', [handoff]);
        renderChat('c-ho-fail');
        state('c-ho-fail', 2, { state: 'failed', endedAt: 2_000, error: 'the turn ended failed' });
        expect(screen.getByTestId('tool-source').textContent).toBe('Hand-off · failed');
        fireEvent.click(screen.getByTestId('voice-handoff-summary'));
        expect(screen.getByTestId('voice-handoff-error').textContent).toContain(
          'the turn ended failed',
        );
      });

      it("names who sent it when it was not this call's voice agent", () => {
        seedChat('c-ho-from', [handoff]);
        renderChat('c-ho-from');
        state('c-ho-from', 2, { state: 'waiting', from: 'Manager' });
        expect(screen.getByTestId('voice-handoff').textContent).toContain(
          'Manager asked the agent',
        );
      });

      it('a hand-off from before its state was kept still reads as a row, with no state', () => {
        seedChat('c-ho-old', [handoff]);
        renderChat('c-ho-old');
        expect(screen.getByTestId('voice-handoff').textContent).toContain('Asked the agent');
        expect(screen.queryByTestId('voice-handoff-state')).toBeNull();
      });
    });

    it('does NOT flag an ordinary turn that carries no goalTrigger', () => {
      seedChat('c-no-goal-trigger', [
        { seq: 0, kind: 'message', role: 'user', content: 'just a normal message' },
      ]);
      renderChat('c-no-goal-trigger');
      expect(screen.queryByTestId('goal-trigger')).toBeNull();
      expect(screen.getByText('just a normal message')).toBeInTheDocument();
    });
  });

  describe('Account switch status line (spec/10 § Backend credentials)', () => {
    it('is a muted status line, not an assistant message', () => {
      seedChat('c-acct-switch', [
        {
          seq: 0,
          kind: 'message',
          role: 'system',
          content: 'Switched from Default to work — Default is out of credit',
          accountSwitch: { from: 'Default', to: 'work' },
        },
      ]);
      renderChat('c-acct-switch');
      const line = screen.getByTestId('account-switch');
      expect(line.className).toBe('call-summary-line');
      expect(line.textContent).toBe('Switched from Default to work — Default is out of credit');
    });
  });

  describe('Claude Code synthetic replies (spec/02 § Per-turn process)', () => {
    it('names the resume placeholder as an interrupted turn, quoting what Claude Code inserted', () => {
      seedChat('c-synthetic', [
        {
          seq: 0,
          kind: 'message',
          role: 'system',
          content: 'No response requested.',
          synthetic: true,
        },
      ]);
      renderChat('c-synthetic');
      const line = screen.getByTestId('synthetic-notice');
      expect(line.textContent).toBe(
        '› Turn interruptedClaude Code inserted “No response requested.”',
      );
    });

    it('shows any other synthetic reply as itself, attributed to Claude Code', () => {
      seedChat('c-synthetic-other', [
        {
          seq: 0,
          kind: 'message',
          role: 'system',
          content: 'Something else.',
          synthetic: true,
        },
      ]);
      renderChat('c-synthetic-other');
      const line = screen.getByTestId('synthetic-notice');
      expect(line.textContent).toBe('› Claude Code inserted “Something else.”');
    });

    it('does NOT treat an unflagged message with the same words as synthetic', () => {
      seedChat('c-synthetic-quoted', [
        { seq: 0, kind: 'message', role: 'assistant', content: 'No response requested.' },
      ]);
      renderChat('c-synthetic-quoted');
      expect(screen.queryByTestId('synthetic-notice')).toBeNull();
      expect(screen.getByText('No response requested.')).toBeInTheDocument();
    });
  });

  it('renders an unknown/system entry kind as a plain .system line', () => {
    seedChat('c-system', [{ seq: 1, kind: 'system', content: 'connection restored' }]);
    renderChat('c-system');
    expect(document.querySelector('.system')?.textContent).toBe('connection restored');
  });

  // spec/14 § Background task completions — a completion notice from the
  // Claude Code layer underneath is its own transcript entry, badged as coming
  // from that layer, NOT a bare system message the user has to decode.
  it('renders a background command completion as a badged card with its exit code', () => {
    seedChat('c-bg-cmd', [
      {
        seq: 1,
        kind: 'message',
        role: 'system',
        content: 'Background command "Build web package to compile CSS" completed (exit code 0)',
      },
    ]);
    renderChat('c-bg-cmd');
    const card = screen.getByTestId('bg-task');
    expect(screen.getByTestId('bg-task-badge')).toBeInTheDocument();
    expect(screen.getByTestId('bg-task-title').textContent).toBe(
      'Build web package to compile CSS',
    );
    expect(card.textContent).toContain('exit 0');
    // It must NOT also render as an ordinary message bubble.
    expect(screen.queryByTestId('msg-content')).not.toBeInTheDocument();
  });

  it('renders a background agent completion as an agent, with no exit code', () => {
    seedChat('c-bg-agent', [
      {
        seq: 1,
        kind: 'message',
        role: 'system',
        content: 'Agent "Diagnose 25045 test failures" completed',
      },
    ]);
    renderChat('c-bg-agent');
    const card = screen.getByTestId('bg-task');
    expect(screen.getByTestId('bg-task-title').textContent).toBe('Diagnose 25045 test failures');
    expect(card.textContent).toContain('agent');
    expect(card.textContent).not.toContain('exit');
  });

  // spec/14 § Background task completions — replay (and any host on a host
  // predating the host-side lifting) hands the surface the WHOLE raw
  // `<task-notification>` block as a user turn. It is not something the user typed
  // and he does not need to read it, so it renders as one quiet line with the
  // block a chevron away — never a user bubble.
  describe('raw task-notification user turn (spec/14 § Background task completions)', () => {
    const RAW_COMMAND_NOTIFICATION = [
      '<task-notification>',
      '<task-id>baiw888mq</task-id>',
      '<tool-use-id>toolu_019qoZTEw4vif4xvr1padB3a</tool-use-id>',
      '<output-file>/tmp/claude-1000/9a1710c0/tasks/baiw888mq.output</output-file>',
      '<status>completed</status>',
      '<summary>Background command "Build web package to compile CSS" completed (exit code 0)</summary>',
      '</task-notification>',
    ].join('\n');

    it('renders a raw notification as a collapsed badged line, not a user bubble', () => {
      seedChat('c-raw-notif', [
        { seq: 1, kind: 'message', role: 'user', content: RAW_COMMAND_NOTIFICATION },
        { seq: 2, kind: 'message', role: 'assistant', content: 'The build is done.' },
      ]);
      renderChat('c-raw-notif');
      const row = screen.getByTestId('bg-task-notice');
      expect(row.getAttribute('data-open')).toBe('false');
      expect(screen.getByTestId('bg-task-notice-summary').textContent).toContain(
        'Background command "Build web package to compile CSS" completed (exit code 0)',
      );
      // Badged as coming from the layer underneath, same as a lifted completion.
      expect(screen.getByTestId('bg-task-notice-badge')).toBeInTheDocument();
      // Transcript furniture: no user bubble, and none of the block's plumbing
      // (task ids, output paths) on screen while collapsed.
      expect(document.querySelector('.msg-user')).toBeNull();
      expect(row.textContent).not.toContain('tool-use-id');
      expect(row.textContent).not.toContain('baiw888mq');
      // The assistant reply reacting to it still renders normally.
      expect(screen.getByText('The build is done.')).toBeInTheDocument();
    });

    it('reveals the whole raw block on expand', () => {
      seedChat('c-raw-notif-open', [
        { seq: 1, kind: 'message', role: 'user', content: RAW_COMMAND_NOTIFICATION },
      ]);
      renderChat('c-raw-notif-open');
      fireEvent.click(screen.getByTestId('bg-task-notice-summary'));
      const detail = screen.getByTestId('bg-task-notice-detail').textContent ?? '';
      expect(detail).toContain('<task-notification>');
      expect(detail).toContain('toolu_019qoZTEw4vif4xvr1padB3a');
      expect(screen.getByTestId('bg-task-notice').getAttribute('data-open')).toBe('true');
    });

    it('reads as a plain "Background task" when the block carries no summary', () => {
      // No sentence is invented for it — the raw block is still one click away.
      seedChat('c-raw-notif-bare', [
        {
          seq: 1,
          kind: 'message',
          role: 'user',
          content: '<task-notification>\n<status>killed</status>\n</task-notification>',
        },
      ]);
      renderChat('c-raw-notif-bare');
      expect(screen.getByTestId('bg-task-notice-summary').textContent).toContain('Background task');
      expect(document.querySelector('.msg-user')).toBeNull();
    });

    it('takes precedence over the job-trigger treatment when it is the first user turn', () => {
      // A job-spawned chat whose first user turn happens to be a notification
      // must not read as the job's own trigger payload.
      seedChat(
        'c-raw-notif-first',
        [{ seq: 0, kind: 'message', role: 'user', content: RAW_COMMAND_NOTIFICATION }],
        { jobId: 'job_bus_watch' },
      );
      renderChat('c-raw-notif-first');
      expect(screen.getByTestId('bg-task-notice')).toBeInTheDocument();
      expect(screen.queryByTestId('job-trigger')).not.toBeInTheDocument();
    });

    it('leaves a user message that merely mentions the tag as an ordinary bubble', () => {
      seedChat('c-raw-notif-mention', [
        {
          seq: 1,
          kind: 'message',
          role: 'user',
          content: 'what does <task-notification> actually mean?',
        },
      ]);
      renderChat('c-raw-notif-mention');
      expect(screen.queryByTestId('bg-task-notice')).not.toBeInTheDocument();
      expect(screen.getByTestId('msg-content').textContent).toContain('what does');
    });
  });

  it('leaves an ordinary system message rendering as it did', () => {
    seedChat('c-plain-system', [
      { seq: 1, kind: 'message', role: 'system', content: 'Session resumed' },
    ]);
    renderChat('c-plain-system');
    expect(screen.queryByTestId('bg-task')).not.toBeInTheDocument();
    expect(screen.getByTestId('msg-content').textContent).toContain('Session resumed');
  });

  it('renders the empty-state graphic when a known chat has no timeline entries', () => {
    seedChat('c-truly-empty', []);
    renderChat('c-truly-empty');
    expect(screen.getByTestId('empty-chat')).toBeInTheDocument();
  });

  it('shows the "thinking…" indicator whenever running, hiding it only while a message actively streams', async () => {
    seedChat('c-thinking', [{ seq: 1, kind: 'message', role: 'user', content: 'go' }]);
    useChatStore.setState((s) => ({
      chats: {
        ...s.chats,
        ['c-thinking']: { ...s.chats['c-thinking']!, chatStatus: { state: 'running', since: 0 } },
      },
    }));
    renderChat('c-thinking');
    // Waiting for the first token → shows.
    expect(screen.getByTestId('thinking-indicator')).toBeInTheDocument();

    // A message is actively STREAMING → the caret shows progress, so hide the dots.
    useChatStore.setState((s) => ({
      timelines: {
        ...s.timelines,
        ['c-thinking']: [
          s.timelines['c-thinking']![0]!,
          { seq: 2, kind: 'message', role: 'assistant', content: 'let me', streaming: true, at: 0 },
        ],
      },
    }));
    await waitFor(() => {
      expect(screen.queryByTestId('thinking-indicator')).not.toBeInTheDocument();
    });

    // The message SETTLES but the chat is still running (agent now thinking / doing
    // tool calls before the next message) → the indicator must come BACK, so the
    // mid-turn gap never looks stuck. (This is the bug being fixed.)
    useChatStore.setState((s) => ({
      timelines: {
        ...s.timelines,
        ['c-thinking']: [
          s.timelines['c-thinking']![0]!,
          { seq: 2, kind: 'message', role: 'assistant', content: 'let me research this', at: 0 },
        ],
      },
    }));
    await waitFor(() => {
      expect(screen.getByTestId('thinking-indicator')).toBeInTheDocument();
    });

    // Turn ends → idle → indicator gone.
    useChatStore.setState((s) => ({
      chats: {
        ...s.chats,
        ['c-thinking']: { ...s.chats['c-thinking']!, chatStatus: { state: 'idle', since: 0 } },
      },
    }));
    await waitFor(() => {
      expect(screen.queryByTestId('thinking-indicator')).not.toBeInTheDocument();
    });
  });

  // spec/04 ## Message queueing — the queued block is the LAST thing in the
  // stream: below every message and below the thinking indicator, so its
  // position on screen reads as "not yet sent".
  it('renders the queued block below the thinking indicator, not above it', () => {
    seedChat('c-queued-order', [
      { seq: 1, kind: 'message', role: 'user', content: 'the running turn' },
      {
        seq: 2,
        kind: 'message',
        role: 'user',
        content: 'first queued turn',
        queued: true,
        localId: 'QO1',
      },
      {
        seq: 3,
        kind: 'message',
        role: 'user',
        content: 'second queued turn',
        queued: true,
        localId: 'QO2',
      },
    ]);
    useChatStore.setState((s) => ({
      chats: {
        ...s.chats,
        ['c-queued-order']: {
          ...s.chats['c-queued-order']!,
          chatStatus: { state: 'running', since: 0 },
        },
      },
    }));
    renderChat('c-queued-order');

    const stream = screen.getByTestId('chat-stream');
    const order = Array.from(
      stream.querySelectorAll('[data-testid="msg"], [data-testid="thinking-indicator"]'),
    ).map((el) => {
      if (el.getAttribute('data-testid') === 'thinking-indicator') return 'thinking';
      // Read the body only — drop the queued chip row, whose wording is the
      // queue-position chip's business (spec/04 ## Message queueing), not this
      // test's. Matching on its text would re-break this on every reword.
      const body = el.cloneNode(true) as HTMLElement;
      body.querySelector('[data-testid="queued-tools"]')?.remove();
      return (body.textContent ?? '').trim();
    });
    expect(order).toEqual([
      'the running turn',
      'thinking',
      'first queued turn',
      'second queued turn',
    ]);
    // And the queue's own order is preserved across the split.
    const queued = stream.querySelectorAll('[data-queued="true"]');
    expect(queued[0]).toHaveTextContent('first queued turn');
    expect(queued[1]).toHaveTextContent('second queued turn');
  });

  // The indicator belongs to the LIVE transcript, so "is the last message
  // streaming?" must ignore the queued tail — otherwise type-ahead makes the
  // dots reappear underneath an actively streaming reply.
  it('hides the indicator while the last LIVE message streams, even with a queued turn below it', () => {
    seedChat('c-queued-streaming', [
      { seq: 1, kind: 'message', role: 'user', content: 'go' },
      { seq: 2, kind: 'message', role: 'assistant', content: 'let me', streaming: true },
      {
        seq: 3,
        kind: 'message',
        role: 'user',
        content: 'and also this',
        queued: true,
        localId: 'QS1',
      },
    ]);
    useChatStore.setState((s) => ({
      chats: {
        ...s.chats,
        ['c-queued-streaming']: {
          ...s.chats['c-queued-streaming']!,
          chatStatus: { state: 'running', since: 0 },
        },
      },
    }));
    renderChat('c-queued-streaming');
    expect(screen.queryByTestId('thinking-indicator')).not.toBeInTheDocument();
    expect(screen.getByTestId('queued-tools')).toBeInTheDocument();
  });

  // spec/12 — `deliveryPending` is NOT `queued`: a message being sent has left
  // the queue, so it sits in the live transcript ABOVE the indicator.
  it('keeps a delivery-pending (sending) message above the thinking indicator', () => {
    usePresenceStore.getState().setHostOnline('d1', true);
    seedChat('c-pending-order', [
      { seq: 1, kind: 'message', role: 'user', content: 'earlier turn' },
      {
        seq: 2,
        kind: 'message',
        role: 'user',
        content: 'sending this one',
        deliveryPending: true,
        localId: 'DP1',
      },
    ]);
    useChatStore.setState((s) => ({
      chats: {
        ...s.chats,
        ['c-pending-order']: {
          ...s.chats['c-pending-order']!,
          chatStatus: { state: 'running', since: 0 },
        },
      },
    }));
    renderChat('c-pending-order');

    const sending = screen.getByText('sending this one').closest('[data-testid="msg"]')!;
    const indicator = screen.getByTestId('thinking-indicator');
    expect(sending.compareDocumentPosition(indicator) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('a tool_call with toolArgs entirely omitted does not crash (falls back to an empty args object)', () => {
    seedChat('c-tool-noargs', [{ seq: 1, kind: 'tool_call', tool: 'Bash' }]);
    renderChat('c-tool-noargs');
    const tc = screen.getByTestId('tool-call');
    expect(tc.getAttribute('data-edit')).toBeNull();
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    expect(screen.getByTestId('tool-call-detail').textContent).toBe('');
  });

  it('a tool-call whose name matches /edit|write/ but lacks file_path/old_string/new_string falls back to the generic disclosure', () => {
    seedChat('c-tool-notedit', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'EditSomething',
        toolArgs: { note: 'no file path here' },
      },
    ]);
    renderChat('c-tool-notedit');
    const tc = screen.getByTestId('tool-call');
    expect(tc.getAttribute('data-edit')).toBeNull();
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    expect(screen.getByTestId('tool-call-detail').textContent).toContain('no file path here');
  });

  it('an edit tool-call with only new_string (no old_string) is still treated as an edit, with an empty old side', () => {
    seedChat('c-tool-newonly', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'Write',
        toolArgs: { file_path: 'fresh.txt', new_string: 'brand new content\n' },
      },
    ]);
    renderChat('c-tool-newonly');
    expect(screen.getByTestId('tool-call').getAttribute('data-edit')).toBe('true');
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    expect(screen.queryAllByTestId('diff-del-line')).toHaveLength(0);
    expect(screen.getAllByTestId('diff-add-line')).toHaveLength(1);
  });

  it('an edit tool-call with only old_string (no new_string) renders only removed lines', () => {
    seedChat('c-tool-oldonly', [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'Edit',
        toolArgs: { file_path: 'gone.txt', old_string: 'deleted content\n' },
      },
    ]);
    renderChat('c-tool-oldonly');
    expect(screen.getByTestId('tool-call').getAttribute('data-edit')).toBe('true');
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    expect(screen.getAllByTestId('diff-del-line')).toHaveLength(1);
    expect(screen.queryAllByTestId('diff-add-line')).toHaveLength(0);
  });

  // ---- Tool-run grouping (spec/14 § Main chat panel — "Tool runs collapse to
  // one row") ----

  it('collapses a consecutive run of tool calls into one narrated row', () => {
    seedChat('c-tool-run', [
      { seq: 1, kind: 'message', role: 'user', content: 'go' },
      {
        seq: 2,
        kind: 'tool_call',
        callId: 'run0k2',
        tool: 'Read',
        toolArgs: { file_path: 'a.ts' },
      },
      { seq: 3, kind: 'tool_result', callId: 'run0k2', tool: 'Read', toolResult: { ok: true } },
      { seq: 4, kind: 'tool_call', callId: 'run0k4', tool: 'Grep', toolArgs: { pattern: 'foo' } },
      { seq: 5, kind: 'tool_result', callId: 'run0k4', tool: 'Grep', toolResult: { hits: 2 } },
      {
        seq: 6,
        kind: 'tool_call',
        callId: 'run0k6',
        tool: 'Read',
        toolArgs: { file_path: 'b.ts' },
      },
      { seq: 7, kind: 'tool_result', callId: 'run0k6', tool: 'Read', toolResult: { ok: true } },
    ]);
    renderChat('c-tool-run');
    const group = screen.getByTestId('tool-group');
    expect(group.getAttribute('data-open')).toBe('false');
    // What the batch did, not what it did it to — no filenames or search terms
    // leak into the collapsed row; that's what expanding is for.
    const summaryText = screen.getByTestId('tool-group-summary').textContent ?? '';
    expect(summaryText).toContain('Read 2 files, searched for 1 pattern');
    expect(summaryText).not.toMatch(/a\.ts|b\.ts|foo/);
    // Collapsed: the six individual rows are not in the transcript.
    expect(screen.queryAllByTestId('tool-call')).toHaveLength(0);
    expect(screen.queryAllByTestId('tool-result')).toHaveLength(0);
    // The message either side of the run is untouched.
    expect(screen.getByText('go')).toBeInTheDocument();
  });

  it('keeps a patch_agent start at the top level, outside the tool-run summary', () => {
    seedChat('c-tool-agent', [
      { seq: 1, kind: 'tool_call', tool: 'Read', toolArgs: { file_path: 'a.ts' } },
      { seq: 2, kind: 'tool_result', tool: 'Read', toolResult: { ok: true } },
      {
        seq: 3,
        kind: 'tool_call',
        tool: 'mcp__patch__patch_agent',
        toolArgs: { title: 'Spawned helper', prompt: 'go' },
        callId: 'g',
      },
      {
        seq: 4,
        kind: 'tool_result',
        tool: 'mcp__patch__patch_agent',
        toolResult: { id: 'x' },
        callId: 'g',
      },
      { seq: 5, kind: 'tool_call', tool: 'Bash', toolArgs: { command: 'ls' } },
      { seq: 6, kind: 'tool_result', tool: 'Bash', toolResult: { code: 0 } },
    ]);
    renderChat('c-tool-agent');
    // The lone calls either side are single rows, not a run: nothing is folded,
    // and the agent start is one of the visible top-level rows.
    expect(screen.queryAllByTestId('tool-group')).toHaveLength(0);
    expect(
      screen.getAllByTestId('tool-call').some((c) => /spawned helper/i.test(c.textContent ?? '')),
    ).toBe(true);
  });

  it('expands a tool-run group into the individual call and result rows', () => {
    seedChat('c-tool-run-open', [
      {
        seq: 1,
        kind: 'tool_call',
        callId: 'run1k1',
        tool: 'Read',
        toolArgs: { file_path: 'a.ts' },
      },
      {
        seq: 2,
        kind: 'tool_result',
        callId: 'run1k1',
        tool: 'Read',
        toolResult: { stdout: 'contents' },
      },
      { seq: 3, kind: 'tool_call', callId: 'run1k3', tool: 'Bash', toolArgs: { command: 'ls' } },
      { seq: 4, kind: 'tool_result', callId: 'run1k3', tool: 'Bash', toolResult: { code: 0 } },
    ]);
    renderChat('c-tool-run-open');
    fireEvent.click(screen.getByTestId('tool-group-summary'));
    expect(screen.getByTestId('tool-group').getAttribute('data-open')).toBe('true');
    expect(screen.getAllByTestId('tool-call')).toHaveLength(2);
    // Each call carries its own result, as it does ungrouped: expand one to read it.
    fireEvent.click(screen.getAllByTestId('tool-call-summary')[0] as HTMLElement);
    expect(screen.getAllByTestId('tool-call-result')[0]?.textContent).toContain('contents');
  });

  it('leaves a run of a single tool call unwrapped — grouping it would save no rows', () => {
    seedChat('c-tool-single', [
      { seq: 1, kind: 'tool_call', tool: 'Bash', callId: 'run2k1', toolArgs: { command: 'ls' } },
      { seq: 2, kind: 'tool_result', tool: 'Bash', callId: 'run2k1', toolResult: { code: 0 } },
    ]);
    renderChat('c-tool-single');
    expect(screen.queryByTestId('tool-group')).not.toBeInTheDocument();
    expect(screen.getByTestId('tool-call')).toBeInTheDocument();
    expect(screen.queryByTestId('tool-result')).not.toBeInTheDocument();
  });

  it('splits a run around a file-edit call, which stays directly in the transcript with its diff', () => {
    seedChat('c-tool-run-edit', [
      {
        seq: 1,
        kind: 'tool_call',
        callId: 'run3k1',
        tool: 'Read',
        toolArgs: { file_path: 'a.ts' },
      },
      { seq: 2, kind: 'tool_result', callId: 'run3k1', tool: 'Read', toolResult: { ok: true } },
      { seq: 3, kind: 'tool_call', callId: 'run3k3', tool: 'Grep', toolArgs: { pattern: 'foo' } },
      { seq: 4, kind: 'tool_result', callId: 'run3k3', tool: 'Grep', toolResult: { hits: 1 } },
      {
        seq: 5,
        kind: 'tool_call',
        callId: 'run3k5',
        tool: 'Edit',
        toolArgs: { file_path: 'a.ts', old_string: 'const a = 1;\n', new_string: 'const a = 2;\n' },
      },
      { seq: 6, kind: 'tool_result', callId: 'run3k5', tool: 'Edit', toolResult: { ok: true } },
      {
        seq: 7,
        kind: 'tool_call',
        callId: 'run3k7',
        tool: 'Bash',
        toolArgs: { command: 'pnpm test' },
      },
      { seq: 8, kind: 'tool_result', callId: 'run3k7', tool: 'Bash', toolResult: { code: 0 } },
      {
        seq: 9,
        kind: 'tool_call',
        callId: 'run3k9',
        tool: 'Read',
        toolArgs: { file_path: 'b.ts' },
      },
      { seq: 10, kind: 'tool_result', callId: 'run3k9', tool: 'Read', toolResult: { ok: true } },
    ]);
    renderChat('c-tool-run-edit');
    // Two groups: the Read/Grep run before the edit, the Bash/Read run after it.
    expect(screen.getAllByTestId('tool-group')).toHaveLength(2);
    // The edit row is NOT swallowed — it renders its own row, diff collapsed
    // until the chevron is clicked (spec/14 § Diffs).
    const edits = screen.getAllByTestId('tool-call');
    expect(edits).toHaveLength(1);
    expect(edits[0]?.getAttribute('data-edit')).toBe('true');
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    expect(screen.getAllByTestId('diff-add-line')).toHaveLength(1);
  });

  it('splits a run around a Monitor call, which stays directly in the transcript', () => {
    seedChat('c-tool-run-monitor', [
      {
        seq: 1,
        kind: 'tool_call',
        callId: 'run4k1',
        tool: 'Read',
        toolArgs: { file_path: 'a.ts' },
      },
      { seq: 2, kind: 'tool_result', callId: 'run4k1', tool: 'Read', toolResult: { ok: true } },
      { seq: 3, kind: 'tool_call', callId: 'run4k3', tool: 'Grep', toolArgs: { pattern: 'foo' } },
      {
        seq: 4,
        kind: 'tool_call',
        callId: 'run4k4',
        tool: 'Monitor',
        toolArgs: { description: 'errors in deploy.log', command: 'tail -f deploy.log' },
      },
    ]);
    renderChat('c-tool-run-monitor');
    expect(screen.getAllByTestId('tool-group')).toHaveLength(1);
    const monitor = screen.getByTestId('tool-call');
    expect(monitor.getAttribute('data-monitor')).toBe('true');
    expect(monitor.textContent).toContain('Watching');
  });

  // spec/14 § Tool runs — once the host has labelled a closed run, the row
  // reads the label; the count is only what it says before that, or instead of
  // a label that failed (and then it says it failed).
  describe('AI tool-run summaries', () => {
    const run: ChatEventEntry[] = [
      {
        seq: 1,
        kind: 'tool_call',
        tool: 'Bash',
        toolArgs: { command: 'pnpm i' },
        callId: 'k1',
      },
      { seq: 2, kind: 'tool_result', tool: 'Bash', toolResult: { code: 0 }, callId: 'k1' },
      {
        seq: 3,
        kind: 'tool_call',
        tool: 'Bash',
        toolArgs: { command: 'pnpm dev' },
        callId: 'k2',
      },
      { seq: 4, kind: 'tool_result', tool: 'Bash', toolResult: { code: 0 }, callId: 'k2' },
      { seq: 5, kind: 'message', role: 'assistant', content: 'Running.' },
    ];
    const summarise = (chatId: string, callIds: string[], extra: object) =>
      act(() => {
        useChatStore.getState().applyEvent({
          type: 'chat.tool_run_summary',
          chatId,
          callIds,
          seq: 6,
          ...extra,
        } as never);
      });

    it('reads the run as its AI summary once one arrives', () => {
      seedChat('c-ai-sum', run);
      renderChat('c-ai-sum');
      const group = screen.getByTestId('tool-group');
      expect(group.getAttribute('data-summary')).toBe('count');
      expect(screen.getByTestId('tool-group-summary').textContent).toContain('Ran 2 commands');
      summarise('c-ai-sum', ['k1', 'k2'], { summary: 'Set up the project locally' });
      expect(screen.getByTestId('tool-group-summary').textContent).toContain(
        'Set up the project locally',
      );
      expect(screen.getByTestId('tool-group').getAttribute('data-summary')).toBe('ai');
      expect(screen.getByTestId('tool-group').getAttribute('data-open')).toBe('false');
    });

    it('marks a run whose summary failed, with the reason, and keeps the count', () => {
      seedChat('c-ai-fail', run);
      renderChat('c-ai-fail');
      summarise('c-ai-fail', ['k1', 'k2'], { summary: null, error: 'no credit' });
      expect(screen.getByTestId('tool-group').getAttribute('data-summary')).toBe('failed');
      expect(screen.getByTestId('tool-group-summary').textContent).toContain('Ran 2 commands');
      expect(screen.getByTestId('tool-group-summary-failed').getAttribute('title')).toBe(
        'Summary failed: no credit',
      );
    });

    it('marks a failed summary as an error, in the danger colour, with the full reason uncut', () => {
      seedChat('c-ai-err', run);
      renderChat('c-ai-err');
      const long = 'You have hit your limit for this account and the summary could not be written';
      summarise('c-ai-err', ['k1', 'k2'], { summary: null, error: long });
      const marker = screen.getByTestId('tool-group-summary-failed');
      expect(marker.getAttribute('role')).toBe('img');
      expect(marker.getAttribute('data-tooltip-full')).not.toBeNull();
      expect(marker.className).toContain('tool-summary-failed');
      expect(marker.innerHTML).toContain('circle-alert');
    });

    it('marks a failed summary with a neutral glyph, not a warning triangle', () => {
      seedChat('c-ai-neutral', run);
      renderChat('c-ai-neutral');
      summarise('c-ai-neutral', ['k1', 'k2'], { summary: null, error: 'no credit' });
      const marker = screen.getByTestId('tool-group-summary-failed');
      expect(marker.innerHTML).not.toContain('triangle-alert');
      expect(marker.querySelector('svg')).not.toBeNull();
    });

    it('reads a live narration on a run that has grown past what it was written for', () => {
      seedChat('c-ai-live', run);
      renderChat('c-ai-live');
      summarise('c-ai-live', ['k1'], { summary: 'Installing dependencies…', live: true });
      expect(screen.getByTestId('tool-group-summary').textContent).toContain(
        'Installing dependencies…',
      );
    });

    it('narrates a lone call too, never leaving it as a bare static row', () => {
      seedChat('c-ai-lone', [
        {
          seq: 1,
          kind: 'tool_call',
          tool: 'Read',
          toolArgs: { file_path: '/a/01M4N7ZF-image.png' },
          callId: 'p1',
        },
      ]);
      renderChat('c-ai-lone');
      expect(screen.getByText(/Read 01M4N7ZF-image\.png/)).toBeTruthy();
      summarise('c-ai-lone', ['p1'], { summary: 'Looking at the picture…', live: true });
      expect(screen.getByText('Looking at the picture…')).toBeTruthy();
      expect(screen.queryByText(/Read 01M4N7ZF/)).toBeNull();
    });

    it('does not put a label written for other calls on a run', () => {
      seedChat('c-ai-other', run);
      renderChat('c-ai-other');
      summarise('c-ai-other', ['k1', 'k2', 'k3'], { summary: 'Something else' });
      expect(screen.getByTestId('tool-group-summary').textContent).not.toContain('Something else');
    });
  });

  it("labels a live run from its tool calls alone, never the agent's prose", () => {
    seedChat('c-narration', [
      {
        seq: 1,
        kind: 'message',
        role: 'assistant',
        content: 'Researching how to set up shaver…',
      },
      { seq: 2, kind: 'tool_call', tool: 'WebSearch', toolArgs: { query: 'shaver' } },
      { seq: 3, kind: 'tool_call', tool: 'Read', toolArgs: { file_path: '/a/poll.ts' } },
    ]);
    renderChat('c-narration');
    const text = screen.getByTestId('tool-group-summary').textContent ?? '';
    expect(text).toContain('Searched the web, read 1 file');
    expect(text).not.toContain('Researching');
    expect(screen.getByTestId('tool-group').getAttribute('data-summary')).toBe('count');
  });

  it('narrates the batch by kind of work, in the order each kind first happened', () => {
    seedChat('c-tool-run-many', [
      { seq: 1, kind: 'tool_call', tool: 'Read' },
      { seq: 2, kind: 'tool_call', tool: 'Grep' },
      { seq: 3, kind: 'tool_call', tool: 'Bash' },
      { seq: 4, kind: 'tool_call', tool: 'Glob' },
      { seq: 5, kind: 'tool_call', tool: 'WebFetch' },
    ]);
    renderChat('c-tool-run-many');
    const text = screen.getByTestId('tool-group-summary').textContent ?? '';
    expect(text).toContain('Read 1 file, searched for 2 patterns, ran 1 command, fetched 1 page');
  });

  it("keeps a grouped call's target out of the collapsed row, visible only once expanded", () => {
    seedChat('c-tool-run-targets', [
      {
        seq: 1,
        kind: 'tool_call',
        callId: 'run5k1',
        tool: 'Grep',
        toolArgs: { pattern: 'timeout' },
      },
      {
        seq: 2,
        kind: 'tool_result',
        callId: 'run5k1',
        tool: 'Grep',
        toolResult: { files: ['src/poll.ts'] },
      },
      {
        seq: 3,
        kind: 'tool_call',
        callId: 'run5k3',
        tool: 'Bash',
        toolArgs: { command: 'pnpm test' },
      },
      { seq: 4, kind: 'tool_result', callId: 'run5k3', tool: 'Bash', toolResult: { code: 0 } },
    ]);
    renderChat('c-tool-run-targets');
    const collapsedText = screen.getByTestId('tool-group-summary').textContent ?? '';
    expect(collapsedText).toContain('Searched for 1 pattern, ran 1 command');
    expect(collapsedText).not.toMatch(/timeout|pnpm test/);
    fireEvent.click(screen.getByTestId('tool-group-summary'));
    const expanded = screen.getByTestId('tool-group-detail').textContent ?? '';
    expect(expanded).toContain('timeout');
    expect(expanded).toContain('pnpm test');
  });

  it('keeps a long Bash command out of the collapsed row entirely, not merely truncated', () => {
    const longCommand = `echo ${'x'.repeat(80)}`;
    seedChat('c-tool-run-long-cmd', [
      { seq: 1, kind: 'tool_call', callId: 'k1', tool: 'Bash', toolArgs: { command: longCommand } },
      { seq: 2, kind: 'tool_result', callId: 'k1', tool: 'Bash', toolResult: { code: 0 } },
      { seq: 3, kind: 'tool_call', callId: 'k3', tool: 'Read', toolArgs: { file_path: 'a.ts' } },
      { seq: 4, kind: 'tool_result', callId: 'k3', tool: 'Read', toolResult: { ok: true } },
    ]);
    renderChat('c-tool-run-long-cmd');
    const text = screen.getByTestId('tool-group-summary').textContent ?? '';
    expect(text).toContain('Ran 1 command, read 1 file');
    expect(text).not.toContain(longCommand);
    fireEvent.click(screen.getByTestId('tool-group-summary'));
    fireEvent.click(screen.getAllByTestId('tool-call-summary')[0] as HTMLElement);
    expect(screen.getAllByTestId('tool-call-detail')[0]?.textContent).toContain(longCommand);
  });

  // ---- Scroll-position memory across a close/reopen ----

  it('restores a remembered (non-bottom) scroll offset when a chat is reopened', async () => {
    const timeline: ChatEventEntry[] = Array.from({ length: 30 }, (_v, i) => ({
      seq: i,
      kind: 'message' as const,
      role: 'user' as const,
      content: `m${i}`,
      at: 0,
    }));
    seedChat('c-remember', timeline);

    const { unmount } = render(
      <MemoryRouter initialEntries={['/chats/c-remember']}>
        <Routes>
          <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
        </Routes>
      </MemoryRouter>,
    );
    let stream = screen.getByTestId('chat-stream');
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 12000 });
    Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 780 });
    // Let the mount-time pin (and the follow-effect's staggered rAF, and its
    // own self-scroll-guard rAF) fully settle before scrolling manually.
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    // User scrolls up and away — remembered as non-bottom.
    stream.scrollTop = 3000;
    stream.dispatchEvent(new Event('scroll'));
    unmount();

    // Reopen the SAME chat — the remembered non-bottom offset is restored
    // (not re-pinned to the bottom).
    render(
      <MemoryRouter initialEntries={['/chats/c-remember']}>
        <Routes>
          <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
        </Routes>
      </MemoryRouter>,
    );
    stream = screen.getByTestId('chat-stream');
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 12000 });
    Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 780 });
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(stream.scrollTop).toBe(3000);
  });

  // Todoist: "patch sometimes switching chat puts you in a different position
  // when you come back". A raw pixel offset is only right if the content
  // above it laid out identically both times — restoring by ANCHOR (which
  // message sat at the top edge) survives the transcript laying out
  // differently between the close and the reopen. jsdom has no layout engine
  // (real geometry stays e2e's, as elsewhere in this file), so `getBoundingClientRect`
  // is stubbed at the prototype level — a per-instance spy would be too late
  // for the reopen's mount-time restore, which runs inside `render()` itself,
  // before a test can reach the freshly mounted message elements.
  it('restores by anchoring to the message that was at the top edge, not the raw offset, when the layout above it has changed', async () => {
    const timeline: ChatEventEntry[] = Array.from({ length: 30 }, (_v, i) => ({
      seq: i,
      kind: 'message' as const,
      role: 'user' as const,
      content: `m${i}`,
      at: 0,
    }));
    seedChat('c-anchor', timeline);

    const originalRect = Element.prototype.getBoundingClientRect;
    const originalScrollHeight = Object.getOwnPropertyDescriptor(
      Element.prototype,
      'scrollHeight',
    )!;
    const originalClientHeight = Object.getOwnPropertyDescriptor(
      Element.prototype,
      'clientHeight',
    )!;
    let phase: 'default' | 'save' | 'reopen' = 'default';
    // Stubbed at the prototype level, not per-instance: the reopen's
    // mount-time restore runs INSIDE `render()`, before a test can reach the
    // freshly mounted stream/message elements to spy on them individually.
    Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
      if (phase === 'default') return originalRect.call(this);
      if (this.getAttribute('data-testid') === 'chat-stream') {
        return { top: 100, bottom: 880 } as DOMRect;
      }
      if (this.getAttribute('data-testid') === 'msg') {
        const seq = Number(this.getAttribute('data-seq'));
        // Save-time layout: messages 0-9 sit above the top edge (bottom <=
        // 100); message 10 straddles it exactly (top 100, delta 0) — the
        // anchor a scroll-away should capture.
        // Reopen-time layout: the same messages, but shifted far down —
        // standing in for markdown/image measurement having grown the
        // content above them while the chat was closed.
        const top =
          phase === 'save'
            ? seq < 10
              ? 100 - (10 - seq) * 20
              : 100 + (seq - 10) * 80
            : seq < 10
              ? -5000 + seq * 20
              : 5000 + (seq - 10) * 80;
        // Messages above the top edge are short (height 20, so 0-9 all fit
        // fully above it); the anchor candidate and everything below it are
        // taller (height 80), matching realistic message bubbles.
        return { top, bottom: top + (seq < 10 ? 20 : 80) } as DOMRect;
      }
      return originalRect.call(this);
    };
    Object.defineProperty(Element.prototype, 'scrollHeight', {
      configurable: true,
      get(this: Element) {
        if (this.getAttribute('data-testid') === 'chat-stream') {
          return phase === 'reopen' ? 20000 : 12000;
        }
        return originalScrollHeight.get!.call(this);
      },
    });
    Object.defineProperty(Element.prototype, 'clientHeight', {
      configurable: true,
      get(this: Element) {
        if (this.getAttribute('data-testid') === 'chat-stream') return 780;
        return originalClientHeight.get!.call(this);
      },
    });

    try {
      const { unmount } = render(
        <MemoryRouter initialEntries={['/chats/c-anchor']}>
          <Routes>
            <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
          </Routes>
        </MemoryRouter>,
      );
      let stream = screen.getByTestId('chat-stream');
      // Let the mount-time pin fully settle before scrolling manually, then
      // switch on the save-time geometry for the scroll-away that follows.
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      phase = 'save';
      stream.scrollTop = 3000;
      stream.dispatchEvent(new Event('scroll'));
      unmount();

      // Reopen the same chat with the shifted (reopen-time) geometry already
      // active, so the mount-time restore-or-pin sees it.
      phase = 'reopen';
      render(
        <MemoryRouter initialEntries={['/chats/c-anchor']}>
          <Routes>
            <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
          </Routes>
        </MemoryRouter>,
      );
      stream = screen.getByTestId('chat-stream');
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      // Anchor restore: scrollTop + (target.top - box.top) + delta, with
      // scrollTop starting at 0, target.top 5000, box.top 100, delta 0.
      expect(stream.scrollTop).toBe(4900);
      // NOT the stale raw offset (3000), which would land on the wrong
      // message now that the layout above it has changed.
      expect(stream.scrollTop).not.toBe(3000);
    } finally {
      Element.prototype.getBoundingClientRect = originalRect;
      Object.defineProperty(Element.prototype, 'scrollHeight', originalScrollHeight);
      Object.defineProperty(Element.prototype, 'clientHeight', originalClientHeight);
    }
  });

  // spec/14 § Messages — Long user messages collapse (accordion): a settled
  // user turn over 8 lines / 600 chars renders clamped with a chevron toggle,
  // collapsed by default.
  describe('long user message accordion (spec/14 § Messages)', () => {
    const LONG_TEXT = Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n');
    const SHORT_TEXT = 'a short message';

    it('renders a long user message collapsed by default, with a toggle', () => {
      seedChat('c-long-user', [{ seq: 0, kind: 'message', role: 'user', content: LONG_TEXT }]);
      renderChat('c-long-user');
      const msg = screen.getByTestId('msg');
      expect(msg.classList.contains('collapsible')).toBe(true);
      expect(msg.classList.contains('collapsed')).toBe(true);
      const content = screen.getByTestId('msg-content');
      expect(content.classList.contains('clamped')).toBe(true);
      expect(screen.getByTestId('msg-collapse-toggle')).toBeTruthy();
    });

    it('expands on toggle click and collapses again on a second click', () => {
      seedChat('c-long-user-2', [{ seq: 0, kind: 'message', role: 'user', content: LONG_TEXT }]);
      renderChat('c-long-user-2');
      const toggle = screen.getByTestId('msg-collapse-toggle');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');

      fireEvent.click(toggle);
      expect(screen.getByTestId('msg-content').classList.contains('clamped')).toBe(false);
      expect(screen.getByTestId('msg').classList.contains('collapsed')).toBe(false);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');

      fireEvent.click(toggle);
      expect(screen.getByTestId('msg-content').classList.contains('clamped')).toBe(true);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
    });

    it('does not collapse a short user message — no toggle rendered', () => {
      seedChat('c-short-user', [{ seq: 0, kind: 'message', role: 'user', content: SHORT_TEXT }]);
      renderChat('c-short-user');
      expect(screen.getByTestId('msg').classList.contains('collapsible')).toBe(false);
      expect(screen.queryByTestId('msg-collapse-toggle')).toBeNull();
      expect(screen.getByTestId('msg-content').classList.contains('clamped')).toBe(false);
    });

    it('does not collapse a long ASSISTANT message — assistant prose is never clamped', () => {
      seedChat('c-long-assistant', [
        { seq: 0, kind: 'message', role: 'assistant', content: LONG_TEXT },
      ]);
      renderChat('c-long-assistant');
      expect(screen.getByTestId('msg').classList.contains('collapsible')).toBe(false);
      expect(screen.queryByTestId('msg-collapse-toggle')).toBeNull();
    });

    it('does not collapse a long user message that is still streaming', () => {
      seedChat('c-long-streaming', [
        { seq: 0, kind: 'message', role: 'user', content: LONG_TEXT, streaming: true },
      ]);
      renderChat('c-long-streaming');
      expect(screen.getByTestId('msg').classList.contains('collapsible')).toBe(false);
      expect(screen.queryByTestId('msg-collapse-toggle')).toBeNull();
    });
  });

  // spec/14 § Main chat panel — Unknown chat. The route names a chat this
  // surface holds no row for. Two situations share that shape and must not
  // look the same: the roster hasn't landed (transient, no actions), and the
  // roster HAS landed without it (a real answer, with a way out).
  describe('unknown chat', () => {
    const getChat = vi.mocked(api.getChat);

    function summaryRow(chatId: string): ChatSummaryRow {
      return {
        chatId,
        name: 'archived one',
        preview: null,
        goalSet: null,
        reminder: null,
        pendingWake: null,
        todos: [],
        hostId: 'd1',
        folder: '/home/tom/projects/old',
        chatStatus: { state: 'idle', since: 0 },
        status: 'archived',
        permissionMode: 'bypassPermissions',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: 0,
        jobId: null,
      };
    }

    beforeEach(() => {
      getChat.mockReset();
    });

    it('shows the loading state and looks nothing up while the roster is still in flight', () => {
      // `_reset()` in the outer beforeEach leaves `hydrated: false`.
      renderChat('c-unknown');
      expect(screen.getByTestId('chat-main-loading')).toBeInTheDocument();
      expect(screen.queryByTestId('chat-main-empty')).toBeNull();
      expect(screen.queryByTestId('chat-missing-retry')).toBeNull();
      expect(getChat).not.toHaveBeenCalled();
    });

    it('looks the chat up by id once the roster has landed without it', async () => {
      getChat.mockRejectedValue(new ApiError(404, 'chat not found: c-unknown', null));
      useChatStore.getState().hydrate([]);
      renderChat('c-unknown');
      await waitFor(() => expect(getChat).toHaveBeenCalledWith('c-unknown'));
    });

    it('renders the dead end with a Manager link and a Retry when the chat really is gone', async () => {
      getChat.mockRejectedValue(new ApiError(404, 'chat not found: c-unknown', null));
      useChatStore.getState().hydrate([]);
      renderChat('c-unknown');
      await waitFor(() => expect(screen.getByTestId('chat-main-empty')).toBeInTheDocument());
      expect(screen.getByText('Chat not found')).toBeInTheDocument();
      expect(screen.getByTestId('chat-missing-detail').textContent).toBe('c-unknown');
      // `/` resolves to the Manager thread, so this is one route rather than a
      // second copy of that resolution.
      expect(screen.getByTestId('chat-missing-manager').getAttribute('href')).toBe('/');
      expect(screen.getByTestId('chat-missing-retry')).toBeInTheDocument();
    });

    it('a chat missing from the ACTIVE roster but present on the server opens normally', async () => {
      // The cold-start roster excludes archived/snoozed/deleted chats, so this
      // is what opening one straight from its URL looks like.
      getChat.mockResolvedValue(summaryRow('c-archived'));
      useChatStore.getState().hydrate([]);
      renderChat('c-archived');
      await waitFor(() => expect(screen.getByTestId('chat-main')).toBeInTheDocument());
      expect(useChatStore.getState().chats['c-archived']?.status).toBe('archived');
    });

    it('Retry re-runs the lookup and opens the chat when it succeeds', async () => {
      getChat.mockRejectedValueOnce(new ApiError(404, 'chat not found: c-later', null));
      useChatStore.getState().hydrate([]);
      renderChat('c-later');
      await waitFor(() => expect(screen.getByTestId('chat-missing-retry')).toBeInTheDocument());
      getChat.mockResolvedValueOnce(summaryRow('c-later'));
      fireEvent.click(screen.getByTestId('chat-missing-retry'));
      await waitFor(() => expect(screen.getByTestId('chat-main')).toBeInTheDocument());
      expect(getChat).toHaveBeenCalledTimes(2);
    });

    it('a lookup that fails for any other reason says so — it does not claim "not found"', async () => {
      getChat.mockRejectedValue(new ApiError(503, 'daemon_timeout', null));
      useChatStore.getState().hydrate([]);
      renderChat('c-unreachable');
      await waitFor(() => expect(screen.getByTestId('chat-main-empty')).toBeInTheDocument());
      expect(screen.getByText('Could not load this chat')).toBeInTheDocument();
      expect(screen.getByTestId('chat-missing-detail').textContent).toBe('daemon_timeout');
      expect(screen.queryByText('Chat not found')).toBeNull();
      // Still a way out, and still retryable.
      expect(screen.getByTestId('chat-missing-manager')).toBeInTheDocument();
      expect(screen.getByTestId('chat-missing-retry')).toBeInTheDocument();
    });
  });
});

// spec/04 § Notes to the agent — a note is its own entry in the transcript, a
// quiet row collapsed by default that opens to the exact text the model was sent.
describe('ChatRoute — notes to the agent (spec/04)', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
  });
  afterEach(() => {
    cleanup();
  });

  it('draws a note as its own collapsed row, labelled, ahead of the message it went with', () => {
    seedChat('c-note', [
      {
        seq: 0,
        kind: 'note',
        noteLabel: 'Goal set',
        content: 'Keep working until it ships.',
      },
      { seq: 1, kind: 'message', role: 'user', content: 'carry on' },
    ]);
    renderChat('c-note');

    const row = screen.getByTestId('note');
    expect(row.getAttribute('data-open')).toBe('false');
    expect(screen.getByTestId('note-summary').textContent).toContain('Goal set');
    expect(screen.queryByText('Keep working until it ships.')).toBeNull();
    // The message itself carries nothing out-of-band.
    expect(screen.queryByTestId('system-context')).toBeNull();
    expect(screen.getByText('carry on')).toBeTruthy();
  });

  it('expands on click to the exact text the model was sent', () => {
    seedChat('c-note-2', [
      { seq: 0, kind: 'note', noteLabel: 'Hook advice', content: 'a little terse' },
    ]);
    renderChat('c-note-2');

    fireEvent.click(screen.getByTestId('note-summary'));
    expect(screen.getByTestId('note').getAttribute('data-open')).toBe('true');
    expect(screen.getByTestId('note-detail').textContent).toContain('a little terse');
  });
});

// LEGACY records only (written before notes were their own entries): a turn's
// captured `<system-reminder>` blocks render as a collapsed, click-to-expand box
// at that turn, never inlined into the bubble text and never open by default.
describe('ChatRoute — legacy system-reminder disclosure', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
  });
  afterEach(() => {
    cleanup();
  });

  it('renders a captured reminder collapsed by default, with the label as its summary', () => {
    seedChat('c-sysctx', [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: 'carry on',
        systemContext: [
          {
            source: 'patch',
            label: 'Turn interrupted by restart',
            text: 'This turn was already running when the host restarted.',
          },
        ],
      },
    ]);
    renderChat('c-sysctx');

    const disclosure = screen.getByTestId('system-context');
    expect(disclosure.getAttribute('data-open')).toBe('false');
    expect(screen.getByTestId('system-context-summary').textContent).toContain(
      'Turn interrupted by restart',
    );
    expect(screen.queryByTestId('system-context-detail')).toBeNull();
    expect(screen.queryByText('This turn was already running when the host restarted.')).toBeNull();
  });

  it('expands on click to show the raw reminder text', () => {
    seedChat('c-sysctx-2', [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: 'go',
        systemContext: [
          {
            source: 'patch',
            label: 'Broadcast digest',
            text: 'Recent broadcasts: bus leaves in 5',
          },
        ],
      },
    ]);
    renderChat('c-sysctx-2');

    fireEvent.click(screen.getByTestId('system-context-summary'));
    expect(screen.getByTestId('system-context').getAttribute('data-open')).toBe('true');
    expect(screen.getByTestId('system-context-detail').textContent).toContain(
      'Recent broadcasts: bus leaves in 5',
    );
  });

  it('renders one disclosure per captured reminder when a turn carried more than one', () => {
    seedChat('c-sysctx-3', [
      {
        seq: 0,
        kind: 'message',
        role: 'user',
        content: 'go',
        systemContext: [
          { source: 'patch', label: 'Broadcast digest', text: 'bus leaves in 5' },
          { source: 'patch', label: 'Todo list updated', text: 'the user edited the list' },
        ],
      },
    ]);
    renderChat('c-sysctx-3');

    const disclosures = screen.getAllByTestId('system-context');
    expect(disclosures).toHaveLength(2);
  });

  it('shows no disclosure at all on an ordinary turn', () => {
    seedChat('c-sysctx-4', [{ seq: 0, kind: 'message', role: 'user', content: 'hello' }]);
    renderChat('c-sysctx-4');

    expect(screen.queryByTestId('system-context')).toBeNull();
  });
});

describe('ChatRoute — provider-level context panel (spec/02)', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
  });
  afterEach(() => {
    cleanup();
  });

  it('shows no panel at all on a chat that has received none', () => {
    seedChat('c-pctx-1', [{ seq: 0, kind: 'message', role: 'user', content: 'hello' }]);
    renderChat('c-pctx-1');
    expect(screen.queryByTestId('provider-context-panel')).toBeNull();
  });

  it('renders a collapsed row per providerType, not per occurrence', () => {
    seedChat('c-pctx-2', [{ seq: 0, kind: 'message', role: 'user', content: 'go' }]);
    useChatStore.getState().applyEvent({
      type: 'chat.provider_context',
      chatId: 'c-pctx-2',
      seq: 1,
      providerType: 'model',
      label: 'Model',
      text: 'You are powered by the model named Sonnet 5.',
    });
    // A second occurrence of the SAME providerType must not add a second row.
    useChatStore.getState().applyEvent({
      type: 'chat.provider_context',
      chatId: 'c-pctx-2',
      seq: 2,
      providerType: 'total_tokens_reminder',
      label: 'Tokens remaining',
      text: '14,961,549 tokens left',
    });
    useChatStore.getState().applyEvent({
      type: 'chat.provider_context',
      chatId: 'c-pctx-2',
      seq: 3,
      providerType: 'total_tokens_reminder',
      label: 'Tokens remaining',
      text: '14,900,000 tokens left',
    });
    renderChat('c-pctx-2');

    const rows = screen.getAllByTestId('provider-context');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.getAttribute('data-open')).toBe('false');
    // The repeated one names its count rather than only showing the latest
    // occurrence with no sign the earlier one ever happened.
    const summaries = screen.getAllByTestId('provider-context-summary').map((el) => el.textContent);
    expect(summaries.some((t) => t?.includes('Model'))).toBe(true);
    expect(summaries.some((t) => t?.includes('Tokens remaining ×2'))).toBe(true);
  });

  it('expands on click to show the latest text, not a stale earlier one', () => {
    seedChat('c-pctx-3', [{ seq: 0, kind: 'message', role: 'user', content: 'go' }]);
    useChatStore.getState().applyEvent({
      type: 'chat.provider_context',
      chatId: 'c-pctx-3',
      seq: 1,
      providerType: 'date',
      label: 'Date',
      text: "Today's date is 2026-09-25.",
    });
    renderChat('c-pctx-3');

    fireEvent.click(screen.getByTestId('provider-context-summary'));
    expect(screen.getByTestId('provider-context').getAttribute('data-open')).toBe('true');
    expect(screen.getByTestId('provider-context-detail').textContent).toContain(
      "Today's date is 2026-09-25.",
    );
  });

  describe('providerContextVerbosity', () => {
    afterEach(() => {
      usePreferencesStore.setState({ preferences: DEFAULT_PREFERENCES, loaded: false });
    });

    it('off hides the panel even though the chat has received entries', () => {
      usePreferencesStore.setState({
        preferences: { ...DEFAULT_PREFERENCES, providerContextVerbosity: 'off' },
        loaded: true,
      });
      seedChat('c-pctx-off', [{ seq: 0, kind: 'message', role: 'user', content: 'go' }]);
      useChatStore.getState().applyEvent({
        type: 'chat.provider_context',
        chatId: 'c-pctx-off',
        seq: 1,
        providerType: 'model',
        label: 'Model',
        text: 'You are powered by the model named Sonnet 5.',
      });
      renderChat('c-pctx-off');
      expect(screen.queryByTestId('provider-context-panel')).toBeNull();
    });

    it('full opens every row by default', () => {
      usePreferencesStore.setState({
        preferences: { ...DEFAULT_PREFERENCES, providerContextVerbosity: 'full' },
        loaded: true,
      });
      seedChat('c-pctx-full', [{ seq: 0, kind: 'message', role: 'user', content: 'go' }]);
      useChatStore.getState().applyEvent({
        type: 'chat.provider_context',
        chatId: 'c-pctx-full',
        seq: 1,
        providerType: 'model',
        label: 'Model',
        text: 'You are powered by the model named Sonnet 5.',
      });
      renderChat('c-pctx-full');
      expect(screen.getByTestId('provider-context').getAttribute('data-open')).toBe('true');
      expect(screen.getByTestId('provider-context-detail').textContent).toContain('Sonnet 5');
    });

    it('a per-row click still overrides full closed', () => {
      usePreferencesStore.setState({
        preferences: { ...DEFAULT_PREFERENCES, providerContextVerbosity: 'full' },
        loaded: true,
      });
      seedChat('c-pctx-full-toggle', [{ seq: 0, kind: 'message', role: 'user', content: 'go' }]);
      useChatStore.getState().applyEvent({
        type: 'chat.provider_context',
        chatId: 'c-pctx-full-toggle',
        seq: 1,
        providerType: 'model',
        label: 'Model',
        text: 'You are powered by the model named Sonnet 5.',
      });
      renderChat('c-pctx-full-toggle');
      fireEvent.click(screen.getByTestId('provider-context-summary'));
      expect(screen.getByTestId('provider-context').getAttribute('data-open')).toBe('false');
    });
  });
});

describe('ChatRoute — read watermark follows real visibility, not just mount', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    localStorage.removeItem('patch.readState.v1');
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
  });

  it('re-marks read once the tab becomes visible again, without remounting', () => {
    seedChat('c-vis', [{ seq: 0, kind: 'message', role: 'user', content: 'go' }]);
    renderChat('c-vis');
    // Mount-time markRead already caught it up.
    expect(useChatStore.getState().chats['c-vis']!.lastReadSeq).toBe(0);

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    act(() => {
      // A turn finishes while the tab is backgrounded — the chatStore guard
      // (chatStore.ts's `activeTabVisible`) leaves the watermark behind.
      useChatStore.getState().applyEvent({
        type: 'chat.message',
        chatId: 'c-vis',
        role: 'assistant',
        content: 'finished while you were away',
        seq: 1,
      });
    });
    expect(useChatStore.getState().chats['c-vis']!.lastReadSeq).toBe(0);

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(useChatStore.getState().chats['c-vis']!.lastReadSeq).toBe(1);
  });
});

describe('ChatRoute — the recovery line', () => {
  it('words a typed retry from its field, and a typed interruption offers Continue', () => {
    seedChat('c-recovery', [
      {
        seq: 1,
        kind: 'message',
        role: 'system',
        content: '',
        recovery: { kind: 'retrying', reason: 'error', attempt: 1, of: 3 },
      },
      {
        seq: 2,
        kind: 'message',
        role: 'system',
        content: '',
        recovery: { kind: 'interrupted' },
      },
    ]);
    renderChat('c-recovery');
    expect(screen.getByTestId('recovery-line')).toHaveTextContent(
      'Provider error, retrying (attempt 1 of 3)',
    );
    expect(screen.getByTestId('turn-cut-off')).toBeInTheDocument();
  });
});

describe('ChatRoute — the host was offline line', () => {
  it('renders the record line centred as host and clock span, not as body text', () => {
    seedChat('c-host-line', [
      { seq: 1, kind: 'message', role: 'system', content: 'Mac was offline 16:41 to 17:02' },
    ]);
    renderChat('c-host-line');
    const line = screen.getByTestId('host-line');
    expect(line).toHaveTextContent('Mac was offline');
    expect(line).toHaveTextContent('16:41 to 17:02');
  });

  it('draws back-to-back lines as one outage, but keeps those with a message between', () => {
    seedChat('c-host-run', [
      { seq: 1, kind: 'message', role: 'system', content: 'Mac was offline 17:36 to 17:37' },
      { seq: 2, kind: 'message', role: 'system', content: 'Mac was offline 17:38 to 18:24' },
      { seq: 3, kind: 'message', role: 'system', content: 'Mac was offline 18:25 to 19:16' },
      { seq: 4, kind: 'message', role: 'user', content: 'hello' },
      { seq: 5, kind: 'message', role: 'system', content: 'Mac was offline 20:00 to 20:05' },
    ]);
    renderChat('c-host-run');
    const lines = screen.getAllByTestId('host-line');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toHaveTextContent('17:36 to 19:16');
    expect(lines[1]).toHaveTextContent('20:00 to 20:05');
  });
});
