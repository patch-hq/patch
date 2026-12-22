// The bar at the top of a chat tab: its chips, its tools and its ⋯ menu.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { QuietBar } from './helpers/QuietBar.js';
import { focusedRef } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { type ChatRow, useChatStore, usePresenceStore } from '@patch/client';
import { mockClientApi } from './mockClientApi.js';
import { chat, single } from './layoutFixtures.js';
import { clearHosts } from './presenceHelpers.js';
import { useVoiceStore } from '../stores/voiceStore.js';

const pinChat = vi.hoisted(() => vi.fn());
mockClientApi({ pinChat });

const voice = vi.hoisted(() => ({
  startCall: vi.fn(),
  endVoiceCall: vi.fn(),
  startVoiceCall: vi.fn(),
}));
vi.mock('../lib/voiceController.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/voiceController.js')>()),
  ...voice,
}));

function row(over: Partial<ChatRow> = {}): ChatRow {
  return {
    chatId: 'c1',
    hostId: 'host-b',
    folder: '/work/proj',
    name: 'A chat',
    pinned: false,
    todos: [],
    goal: null,
    reminder: null,
    pendingWake: null,
    snoozedUntil: null,
    jobId: null,
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    ...over,
  } as ChatRow;
}

beforeEach(() => {
  clearHosts();
  useChatStore.getState()._reset();
  useLayoutStore.getState().load(single([chat('c1')]));
});
afterEach(cleanup);

describe('the bar’s actions', () => {
  it('the Manager has a settings button that opens its page', () => {
    render(<QuietBar row={row({ chatId: SPECIAL_THREAD_IDS.manager })} />);
    fireEvent.click(screen.getByTestId('action-manager-settings'));
    expect(focusedRef(useLayoutStore.getState())).toEqual({ kind: 'settings', page: 'manager' });
  });

  it('an ordinary chat offers archive; the Manager does not', () => {
    const { unmount } = render(<QuietBar row={row()} />);
    expect(screen.getByTestId('action-archive')).toBeInTheDocument();
    unmount();
    render(<QuietBar row={row({ chatId: SPECIAL_THREAD_IDS.manager })} />);
    expect(screen.queryByTestId('action-archive')).toBeNull();
  });

  it('reading aloud is in the ⋯ menu, not on the bar', () => {
    render(<QuietBar row={row()} />);
    expect(screen.queryByTestId('action-read-all')).toBeNull();
    fireEvent.click(screen.getByTestId('action-more'));
    expect(screen.getByTestId('head-menu-read-all')).toBeInTheDocument();
  });

  it('Pin in the ⋯ menu pins the chat; once pinned it offers Unpin', async () => {
    pinChat.mockResolvedValue(undefined);
    render(<QuietBar row={row()} />);
    fireEvent.click(screen.getByTestId('action-more'));
    fireEvent.click(screen.getByTestId('head-menu-pin'));
    await waitFor(() => expect(pinChat).toHaveBeenCalledWith('c1', true, expect.anything()));
    cleanup();
    render(<QuietBar row={row({ pinned: true })} />);
    fireEvent.click(screen.getByTestId('action-more'));
    expect(screen.getByTestId('head-menu-pin')).toHaveTextContent('Unpin');
  });

  it('the ⋯ button opens the chat menu', () => {
    render(<QuietBar row={row()} />);
    fireEvent.click(screen.getByTestId('action-more'));
    expect(screen.getByTestId('head-menu')).toBeInTheDocument();
  });
});

describe('the call button', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    usePresenceStore.setState({ connection: 'connected', hostOnline: true });
    useVoiceStore.setState({ call: null });
  });

  it('sits in the bar, and a press starts a call on this chat', () => {
    render(<QuietBar row={row()} />);
    const bar = screen.getByTestId('chat-head-actions');
    expect(bar).toContainElement(screen.getByTestId('call-btn'));
    fireEvent.click(screen.getByTestId('call-btn'));
    expect(voice.startCall).toHaveBeenCalledWith('c1');
  });

  it('right-click opens Call, Hands-free and Voice settings', () => {
    render(<QuietBar row={row()} />);
    fireEvent.contextMenu(screen.getByTestId('call-btn'));
    expect(screen.getByTestId('call-menu').textContent).toMatch(/Call.*Hands-free.*Voice settings/);
    fireEvent.click(screen.getByText('Hands-free'));
    expect(voice.startVoiceCall).toHaveBeenCalledWith('c1', 'hands-free');
  });

  it('is lit while a call is on this chat, and a press ends it', () => {
    useVoiceStore.setState({ call: { chatId: 'c1', paused: null } as never });
    render(<QuietBar row={row()} />);
    const btn = screen.getByTestId('call-btn');
    expect(btn).toHaveAttribute('data-live', 'true');
    fireEvent.click(btn);
    expect(voice.endVoiceCall).toHaveBeenCalled();
    expect(voice.startCall).not.toHaveBeenCalled();
  });

  it('while a call is live on another chat it says it will switch the call here, with no menu', () => {
    useVoiceStore.setState({ call: { chatId: 'other', paused: null } as never });
    render(<QuietBar row={row()} />);
    const btn = screen.getByTestId('call-btn');
    expect(btn).toHaveAttribute('aria-label', 'switch call here');
    expect(btn).not.toHaveAttribute('data-live');
    fireEvent.contextMenu(btn);
    expect(screen.queryByTestId('call-menu')).toBeNull();
    fireEvent.click(btn);
    expect(voice.startCall).toHaveBeenCalledWith('c1');
  });

  it('is disabled while the host is offline', () => {
    usePresenceStore.setState({ hostOnline: false });
    render(<QuietBar row={row()} />);
    expect(screen.getByTestId('call-btn')).toBeDisabled();
  });
});

describe('a chat that needs the user', () => {
  const waiting = { state: 'waiting_for_user', since: 0, waitingOn: 'question' } as const;
  const set = (phase: 'working' | 'complete') =>
    ({
      goals: [
        { id: 'g', title: 'Ship', instructions: '', items: [], judgeChatId: null, complete: false },
      ],
      current: 0,
      phase,
      lastCheck: null,
      startedAt: 0,
    }) as ChatRow['goalSet'];

  it('without a goal shows the pill', () => {
    render(<QuietBar row={row({ chatStatus: waiting })} />);
    expect(screen.getByTestId('waiting-on-you')).toHaveTextContent('Needs your answer');
  });

  it('with an open goal shows one indicator: the goal row says Needs you, and there is no pill', () => {
    render(
      <QuietBar
        row={row({ chatStatus: waiting, goalSet: set('working') })}
        goal={{ text: 'Ship', warn: false }}
      />,
    );
    expect(screen.getByTestId('goal-state')).toHaveTextContent('Needs you');
    expect(screen.queryByTestId('waiting-on-you')).toBeNull();
  });

  it('with a complete goal the chip says Complete, so the pill stays', () => {
    render(
      <QuietBar
        row={row({ chatStatus: waiting, goalSet: set('complete') })}
        goal={{ text: 'Ship', warn: false }}
      />,
    );
    expect(screen.getByTestId('goal-state')).toHaveTextContent('Complete');
    expect(screen.getByTestId('waiting-on-you')).toBeInTheDocument();
  });
});
