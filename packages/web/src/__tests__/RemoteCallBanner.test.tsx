// Call handoff, web side (spec/07 § A call can move between devices): a call
// held by another surface shows as a banner with Switch here and End call, and
// follows the host's records.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { RemoteCallBanner } from '../components/RemoteCallBanner.js';
import { useChatStore } from '../stores/chatStore.js';
import { callCommands } from '../lib/callCommands.js';
import { api } from '../api/rest.js';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { clearCalls, reviseCall, seedCall, signInAsSelf } from './helpers/calls.js';

const onPhone = { surfaceId: 'phone', surfaceKind: 'mobile' };

describe('RemoteCallBanner', () => {
  beforeEach(() => {
    clearCalls();
    signInAsSelf();
  });
  afterEach(() => {
    clearCalls();
    vi.restoreAllMocks();
  });

  it('is hidden with no remote call, and shows device and chat when there is one', () => {
    render(<RemoteCallBanner />);
    expect(screen.queryByTestId('remote-call')).toBeNull();
    useChatStore.setState({
      chats: { ...useChatStore.getState().chats, c1: { name: null } as never },
    });
    act(() => void seedCall('c1', onPhone));
    expect(screen.getByTestId('remote-call').textContent).toContain('your phone');
    expect(screen.getByTestId('remote-call').textContent).toContain('New chat');
  });

  it('says when the call is paused or has lost its line, not only that it is in progress', () => {
    render(<RemoteCallBanner />);
    let record!: ReturnType<typeof seedCall>;
    act(() => void (record = seedCall('c1', onPhone)));
    expect(screen.getByTestId('remote-call').textContent).toContain('Call in progress');
    act(() => void (record = reviseCall(record, { state: 'paused', pauseReason: 'button' })));
    expect(screen.getByTestId('remote-call').textContent).toContain('Call paused');
    act(() => void (record = reviseCall(record, { state: 'lost' })));
    expect(screen.getByTestId('remote-call').textContent).toContain('Call lost contact');
    act(() => void reviseCall(record, { state: 'live' }));
    expect(screen.getByTestId('remote-call').textContent).toContain('Call in progress');
  });

  it('follows a switch of chat, looking up a chat the roster leaves out instead of naming it wrongly', async () => {
    const getChat = vi.spyOn(api, 'getChat').mockResolvedValue({
      chatId: 'snoozed',
      name: 'Boiler quote',
      folder: '/f',
      status: 'active',
    } as never);
    useChatStore.setState({
      hydrated: true,
      chats: { ...useChatStore.getState().chats, c1: { name: 'Garden plan' } as never },
    });
    render(<RemoteCallBanner />);
    let record!: ReturnType<typeof seedCall>;
    act(() => void (record = seedCall('c1', onPhone)));
    expect(screen.getByTestId('remote-call').textContent).toContain('Garden plan');
    act(() => void reviseCall(record, { chatId: 'snoozed' }));
    expect(screen.getByTestId('remote-call').textContent).not.toContain('Garden plan');
    expect(screen.getByTestId('remote-call').textContent).not.toContain('New chat');
    await act(async () => {});
    expect(getChat).toHaveBeenCalledWith('snoozed');
    expect(screen.getByTestId('remote-call').textContent).toContain('Boiler quote');
  });

  it('names the chat the way the sidebar does: Manager for the manager thread, markdown stripped', () => {
    const chats = useChatStore.getState().chats;
    useChatStore.setState({
      chats: {
        ...chats,
        c1: { ...(chats['c1'] ?? {}), name: '**Fix** the boiler' } as never,
        [SPECIAL_THREAD_IDS.manager]: { name: 'manager' } as never,
      },
    });
    render(<RemoteCallBanner />);
    let first!: ReturnType<typeof seedCall>;
    act(() => void (first = seedCall('c1', onPhone)));
    expect(screen.getByTestId('remote-call').textContent).toContain('Fix the boiler');
    act(() => {
      reviseCall(first, { state: 'ended' });
      seedCall(SPECIAL_THREAD_IDS.manager, onPhone);
    });
    expect(screen.getByTestId('remote-call').textContent).toContain('· Manager');
    useChatStore.setState({ chats });
  });

  it('disappears when the other call ends', () => {
    render(<RemoteCallBanner />);
    const record = seedCall('c1', onPhone);
    act(() => void reviseCall(record, { state: 'ended' }));
    expect(screen.queryByTestId('remote-call')).toBeNull();
  });

  it('is hidden for a call that is only ringing', () => {
    render(<RemoteCallBanner />);
    act(
      () =>
        void seedCall('c1', { ...onPhone, state: 'ringing', surfaceId: null, surfaceKind: null }),
    );
    expect(screen.queryByTestId('remote-call')).toBeNull();
  });

  it('is hidden while this surface holds the call', () => {
    render(<RemoteCallBanner />);
    act(() => void seedCall('c1'));
    expect(screen.queryByTestId('remote-call')).toBeNull();
  });

  it('End call asks the host to end that call', () => {
    const request = vi.spyOn(callCommands, 'request').mockImplementation(() => {});
    render(<RemoteCallBanner />);
    let record!: ReturnType<typeof seedCall>;
    act(() => void (record = seedCall('c1', onPhone)));
    fireEvent.click(screen.getByTestId('remote-call-end'));
    expect(request).toHaveBeenCalledWith({ op: 'end', callId: record.callId });
  });

  it('Switch here asks the host to move the call here', () => {
    const request = vi.spyOn(callCommands, 'request').mockImplementation(() => {});
    render(<RemoteCallBanner />);
    let record!: ReturnType<typeof seedCall>;
    act(() => void (record = seedCall('c1', onPhone)));
    fireEvent.click(screen.getByTestId('remote-call-switch'));
    expect(request).toHaveBeenCalledWith({ op: 'move', callId: record.callId });
  });
});
