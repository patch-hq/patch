// Call handoff, phone side (spec/07 § A call can move between devices): a call
// live on another surface shows as a pill with Switch here, and switching
// moves the call here.

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  actAsync,
  actSync,
  byTestId,
  findHost,
  queryHost,
  renderRN as renderRNRaw,
  textOf,
} from './testUtils/render';
import { SELF, signInAsSelf, callRecord, clearCalls, seedCall } from './testUtils/calls';
import { useVoiceStore } from '../src/stores/voiceStore';
import { useChatStore } from '../src/stores/chatStore';

const { switchSpy, endSpy } = vi.hoisted(() => ({ switchSpy: vi.fn(), endSpy: vi.fn() }));
const { getChat } = vi.hoisted(() => ({ getChat: vi.fn() }));
vi.mock('../src/api/rest', async (orig) => ({
  ...(await orig<typeof import('../src/api/rest')>()),
  api: { getChat },
}));
vi.mock('../src/lib/voiceCall', () => ({ switchCallHere: switchSpy, endRemoteCall: endSpy }));

import { RemoteCallPill } from '../src/components/RemoteCallPill';

const remote = callRecord('c1', { callId: 'call-1', surfaceId: 'web-1', surfaceKind: 'web' });
const hold = (r = remote): void => useVoiceStore.getState().applyCallRecord(r, SELF);
const mounted: ReturnType<typeof renderRNRaw>[] = [];
function renderRN(el: React.ReactElement): ReturnType<typeof renderRNRaw> {
  const r = renderRNRaw(el);
  mounted.push(r);
  return r;
}

beforeEach(() => {
  getChat.mockReset();
  getChat.mockRejectedValue(new Error('no such chat in this test'));
  switchSpy.mockClear();
  endSpy.mockClear();
  useChatStore.getState()._reset();
  clearCalls();
  signInAsSelf();
});
afterEach(() => {
  for (const r of mounted.splice(0)) actSync(() => r.unmount());
});

describe('RemoteCallPill', () => {
  it('renders nothing with no remote call', () => {
    expect(renderRN(<RemoteCallPill />).toJSON()).toBeNull();
  });

  it('names the device and the chat', () => {
    useChatStore.setState({
      chats: { c1: { chatId: 'c1', name: 'Garden plan', folder: '/g' } as never },
    });
    hold();
    const r = renderRN(<RemoteCallPill />);
    expect(textOf(findHost(r.root, byTestId('remote-call-pill')))).toContain(
      'Call on your browser · Garden plan',
    );
  });

  it('says when the call is paused or has lost its line', () => {
    useChatStore.setState({
      chats: { c1: { chatId: 'c1', name: 'Garden plan', folder: '/g' } as never },
    });
    hold();
    const r = renderRN(<RemoteCallPill />);
    const text = (): string => textOf(findHost(r.root, byTestId('remote-call-pill')));
    expect(text()).toContain('Call on your browser');
    actSync(() => hold({ ...remote, state: 'paused', pauseReason: 'button', rev: 2 }));
    expect(text()).toContain('Call paused on your browser');
    actSync(() => hold({ ...remote, state: 'lost', rev: 3 }));
    expect(text()).toContain('Call lost contact on your browser');
  });

  it('follows a switch to a chat the roster leaves out by looking it up, not naming it "Chat"', async () => {
    useChatStore.setState({
      chats: { c1: { chatId: 'c1', name: 'Garden plan', folder: '/g' } as never },
    });
    getChat.mockResolvedValue({
      chatId: 'snoozed',
      name: 'Boiler quote',
      folder: '/f',
      status: 'active',
    });
    hold();
    const r = renderRN(<RemoteCallPill />);
    const text = (): string => textOf(findHost(r.root, byTestId('remote-call-pill')));
    expect(text()).toContain('Garden plan');
    actSync(() => hold({ ...remote, chatId: 'snoozed', rev: 2 }));
    expect(text()).not.toContain('Garden plan');
    expect(text()).not.toContain('· Chat');
    await actAsync(async () => {});
    expect(getChat).toHaveBeenCalledWith('snoozed');
    expect(text()).toContain('Boiler quote');
  });

  it('is hidden while this phone is on its own call', () => {
    hold();
    seedCall('c1', { callId: 'own' });
    const r = renderRN(<RemoteCallPill />);
    expect(queryHost(r.root, byTestId('remote-call-pill'))).toBeNull();
  });

  it('Switch here moves that call here', () => {
    hold();
    const r = renderRN(<RemoteCallPill />);
    findHost(r.root, byTestId('remote-call-switch')).props['onPress']();
    expect(switchSpy).toHaveBeenCalledWith('call-1');
  });

  it("End call asks the host to end that chat's call", () => {
    hold();
    const r = renderRN(<RemoteCallPill />);
    findHost(r.root, byTestId('remote-call-end')).props['onPress']();
    expect(endSpy).toHaveBeenCalledWith('call-1');
  });

  it('the store drops the call when the host reports it ended', () => {
    hold();
    hold({ ...remote, state: 'ended', rev: 2 });
    expect(useVoiceStore.getState().calls.calls['call-1']).toBeUndefined();
  });
});
