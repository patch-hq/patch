// The bar at the top of a chat tab: its chips, its tools and its ⋯ menu.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { ChatBar } from '../components/ChatBar.js';
import { focusedRef } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { type ChatRow, useChatStore, usePresenceStore } from '@patch/client';
import { chat, single } from './layoutFixtures.js';
import { clearHosts } from './presenceHelpers.js';
import { useVoiceStore } from '../stores/voiceStore.js';

const pinChat = vi.hoisted(() => vi.fn());
vi.mock('../api/rest.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api/rest.js')>();
  return { ...real, api: { ...real.api, pinChat } };
});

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
    render(<ChatBar row={row({ chatId: SPECIAL_THREAD_IDS.manager })} />);
    fireEvent.click(screen.getByTestId('action-manager-settings'));
    expect(focusedRef(useLayoutStore.getState())).toEqual({ kind: 'settings', page: 'manager' });
  });

  it('an ordinary chat offers archive; the Manager does not', () => {
    const { unmount } = render(<ChatBar row={row()} />);
    expect(screen.getByTestId('action-archive')).toBeInTheDocument();
    unmount();
    render(<ChatBar row={row({ chatId: SPECIAL_THREAD_IDS.manager })} />);
    expect(screen.queryByTestId('action-archive')).toBeNull();
  });

  it('reading aloud is in the ⋯ menu, not on the bar', () => {
    render(<ChatBar row={row()} />);
    expect(screen.queryByTestId('action-read-all')).toBeNull();
    fireEvent.click(screen.getByTestId('action-more'));
    expect(screen.getByTestId('head-menu-read-all')).toBeInTheDocument();
  });

  it('Pin in the ⋯ menu pins the chat; once pinned it offers Unpin', async () => {
    pinChat.mockResolvedValue(undefined);
    render(<ChatBar row={row()} />);
    fireEvent.click(screen.getByTestId('action-more'));
    fireEvent.click(screen.getByTestId('head-menu-pin'));
    expect(pinChat).toHaveBeenCalledWith('c1', true);
    cleanup();
    render(<ChatBar row={row({ pinned: true })} />);
    fireEvent.click(screen.getByTestId('action-more'));
    expect(screen.getByTestId('head-menu-pin')).toHaveTextContent('Unpin');
  });

  it('the ⋯ button opens the chat menu', () => {
    render(<ChatBar row={row()} />);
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
    render(<ChatBar row={row()} />);
    const bar = screen.getByTestId('chat-head-actions');
    expect(bar).toContainElement(screen.getByTestId('call-btn'));
    fireEvent.click(screen.getByTestId('call-btn'));
    expect(voice.startCall).toHaveBeenCalledWith('c1');
  });

  it('right-click opens Call, Hands-free and Voice settings', () => {
    render(<ChatBar row={row()} />);
    fireEvent.contextMenu(screen.getByTestId('call-btn'));
    expect(screen.getByTestId('call-menu').textContent).toMatch(/Call.*Hands-free.*Voice settings/);
    fireEvent.click(screen.getByText('Hands-free'));
    expect(voice.startVoiceCall).toHaveBeenCalledWith('c1', 'hands-free');
  });

  it('is lit while a call is on this chat, and a press ends it', () => {
    useVoiceStore.setState({ call: { chatId: 'c1', paused: null } as never });
    render(<ChatBar row={row()} />);
    const btn = screen.getByTestId('call-btn');
    expect(btn).toHaveAttribute('data-live', 'true');
    fireEvent.click(btn);
    expect(voice.endVoiceCall).toHaveBeenCalled();
    expect(voice.startCall).not.toHaveBeenCalled();
  });

  it('while a call is live on another chat it says it will switch the call here, with no menu', () => {
    useVoiceStore.setState({ call: { chatId: 'other', paused: null } as never });
    render(<ChatBar row={row()} />);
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
    render(<ChatBar row={row()} />);
    expect(screen.getByTestId('call-btn')).toBeDisabled();
  });
});
