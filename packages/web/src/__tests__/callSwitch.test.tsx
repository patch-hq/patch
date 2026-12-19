// spec/07 § Switching a call's chat — the visible notice on the call bar until the new chat is
// ready, and every surface following the call to the chat it moved to.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';
import { SWITCH_NOTICE_MAX_MS } from '@patch/wire/call-bar';
import { VoiceBar } from '../components/VoiceBar.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useChatStore } from '../stores/chatStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useComposerDraftStore } from '../stores/composerDraftStore.js';
import { focusedChatId } from '../model/select.js';
import { openRef } from '../lib/open.js';
import { startCallSwitchFollow, trackSwitches } from '../lib/callSwitchFollow.js';
import { clearCalls, reviseCall, seedCall, callRecord, SELF } from './helpers/calls.js';

const GARDEN = 'chat-garden';
const SHOP = 'chat-shop';

function chats(): void {
  useChatStore.setState({
    chats: {
      [GARDEN]: { chatId: GARDEN, name: 'Garden' },
      [SHOP]: { chatId: SHOP, name: 'Shopping' },
    } as never,
  });
}

describe('the switch notice on the call bar', () => {
  beforeEach(() => {
    clearCalls();
    chats();
    useLayoutStore.getState()._reset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('says Switched to <chat> from the move until the new chat is ready, then goes', () => {
    const record = seedCall(SHOP);
    act(() => useVoiceStore.getState().setCallPhase('listening'));
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-status').dataset.status).toBe('Listening');
    act(() =>
      useVoiceStore.getState().applyCallRecord(reviseCall(record, { chatId: GARDEN }), SELF),
    );
    expect(screen.getByTestId('voice-bar-status').dataset.status).toBe('Switched to Garden');
    act(() => useVoiceStore.getState().clearSwitchedTo());
    expect(screen.getByTestId('voice-bar-status').dataset.status).toBe('Listening');
  });

  it('an agent call is ready when its voice has answered and listens again', () => {
    const record = seedCall(SHOP);
    act(() =>
      useVoiceStore.getState().applyCallRecord(reviseCall(record, { chatId: GARDEN }), SELF),
    );
    act(() => useVoiceStore.getState().setCallPhase('thinking'));
    expect(useVoiceStore.getState().call?.switchedTo).toMatchObject({ chatId: GARDEN });
    act(() => useVoiceStore.getState().setCallPhase('listening'));
    expect(useVoiceStore.getState().call?.switchedTo).toBeNull();
  });

  it('goes by itself after a while, so it cannot stick', () => {
    vi.useFakeTimers();
    const record = seedCall(SHOP);
    act(() => useVoiceStore.getState().setCallPhase('listening'));
    act(() =>
      useVoiceStore.getState().applyCallRecord(reviseCall(record, { chatId: GARDEN }), SELF),
    );
    expect(useVoiceStore.getState().call?.switchedTo).not.toBeNull();
    act(() => vi.advanceTimersByTime(SWITCH_NOTICE_MAX_MS));
    expect(useVoiceStore.getState().call?.switchedTo).toBeNull();
  });
});

describe('following a call to the chat it moved to', () => {
  let stop: () => void;
  beforeEach(() => {
    clearCalls();
    chats();
    useLayoutStore.getState()._reset();
    useComposerDraftStore.setState({ drafts: {} });
    stop = startCallSwitchFollow();
  });
  afterEach(() => stop());

  const move = (surfaceId: string | null, to: string) => {
    const before = callRecord(SHOP, { surfaceId, rev: 1 });
    act(() => useVoiceStore.getState().setCallSet([before], SELF));
    act(() => useVoiceStore.getState().applyCallRecord({ ...before, chatId: to, rev: 2 }, SELF));
  };
  const showing = (): string | null => focusedChatId(useLayoutStore.getState());

  it('the device holding the call opens the new chat, wherever it was', () => {
    openRef({ kind: 'chat', chatId: 'chat-elsewhere' });
    move(SELF, GARDEN);
    expect(showing()).toBe(GARDEN);
  });

  it('another device opens it only if it was showing the chat the call left', () => {
    openRef({ kind: 'chat', chatId: SHOP });
    move('other-device', GARDEN);
    expect(showing()).toBe(GARDEN);
  });

  it('another device showing some other chat stays where it is', () => {
    openRef({ kind: 'chat', chatId: 'chat-elsewhere' });
    move('other-device', GARDEN);
    expect(showing()).toBe('chat-elsewhere');
  });

  it('a chat being typed in is not taken away', () => {
    openRef({ kind: 'chat', chatId: SHOP });
    useComposerDraftStore.setState({ drafts: { [SHOP]: 'half a sentence' } });
    move(SELF, GARDEN);
    expect(showing()).toBe(SHOP);
  });

  it('a call first seen on a chat, or ended, is not a move', () => {
    const known = new Map<string, string>();
    const set = (state: 'live' | 'ended', chatId: string) => ({
      calls: { c: callRecord(chatId, { callId: 'c', state }) },
      ended: {},
    });
    expect(trackSwitches(known, set('live', SHOP))).toEqual([]);
    expect(trackSwitches(known, set('ended', GARDEN))).toEqual([]);
    expect(known.size).toBe(0);
  });
});
