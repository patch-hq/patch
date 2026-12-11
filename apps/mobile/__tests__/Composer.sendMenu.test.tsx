// Long-press on Send (chat-tidy Pad): send after this turn, interrupt and send,
// schedule, add to todo list.

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  renderRN,
  findHost,
  queryHost,
  byLabel,
  byTestId,
  byType,
  actSync,
  actAsync,
  flushMicrotasks,
} from './testUtils/render';
import { usePresenceStore } from '../src/stores/presenceStore';
import { useChatStore } from '../src/stores/chatStore';
import { useUiStore } from '../src/stores/uiStore';
import { deliveryTracker } from '../src/lib/deliveryTracker';
import { __clearAllMmkv } from './stubs/mmkv';

const { setLoop, setTodos } = vi.hoisted(() => ({ setLoop: vi.fn(), setTodos: vi.fn() }));
vi.mock('../src/lib/hookCheck', async (orig) => ({
  ...(await orig<typeof import('../src/lib/hookCheck')>()),
  checkHooks: async () => ({ decision: 'pass' as const, results: [] }),
}));
vi.mock('../src/api/rest', () => ({
  api: { skills: vi.fn().mockResolvedValue({ skills: [] }), setLoop, setTodos },
}));
const wsSend = vi.fn();
vi.mock('../src/api/ws', () => ({
  getWs: () => ({ send: wsSend, safeSend: vi.fn(), requestHistory: vi.fn(), reportFocus: vi.fn() }),
}));

import { useComposerDraftStore } from '../src/lib/composerDraft';
import { Composer } from '../src/components/Composer';
import { toastText } from './helpers/errorTitle';

// No provider today lacks the capability, so the gate is driven from here.
let interruptible = true;
vi.mock('@patch/wire', async (orig) => ({
  ...(await orig<typeof import('@patch/wire')>()),
  modelHasCapability: (m: string | null | undefined, c: string) =>
    c === 'interrupt' ? interruptible : true,
}));

let submitSpy: ReturnType<typeof vi.spyOn>;

function seed(model = 'claude-opus-5-5'): void {
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'd1',
      name: 'Chat',
      folder: '/work',
      chatStatus: { state: 'running', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
      permissionMode: 'default',
      model,
    },
  ]);
}

beforeEach(() => {
  __clearAllMmkv();
  useComposerDraftStore.getState()._reset();
  vi.clearAllMocks();
  interruptible = true;
  usePresenceStore.setState({ connection: 'connected', daemon: 'online' });
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  submitSpy = vi.spyOn(deliveryTracker, 'submit').mockImplementation(() => {});
});
afterEach(() => submitSpy.mockRestore());

function openMenu(text = 'hello') {
  const r = renderRN(<Composer chatId="c1" folder="/work" />);
  actSync(() => findHost(r.root, byType('TextInput')).props['onChangeText'](text));
  const send = findHost(r.root, byLabel('Send message (queued after the current turn)'));
  actSync(() => send.props['onLongPress']());
  return r;
}
const pick = (r: ReturnType<typeof renderRN>, id: string) =>
  actSync(() => findHost(r.root, byTestId(id)).props['onPress']());

describe('Composer — the send menu', () => {
  it('sends after this turn: the chat.input asks to wait', async () => {
    seed();
    const r = openMenu();
    pick(r, 'send-menu-after-turn');
    await flushMicrotasks();
    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(submitSpy.mock.calls[0]![7]).toBe(true);
  });

  it('interrupts and sends: the turn is promoted once delivered', async () => {
    seed();
    const r = openMenu();
    pick(r, 'send-menu-interrupt');
    await flushMicrotasks();
    const localId = submitSpy.mock.calls[0]![2];
    expect(wsSend).toHaveBeenCalledWith({ type: 'chat.promote_request', chatId: 'c1', localId });
  });

  it('offers interrupt only to a model that can be interrupted', () => {
    seed('claude-opus-5-5');
    interruptible = false;
    const r = renderRN(<Composer chatId="c1" folder="/work" />);
    actSync(() => findHost(r.root, byType('TextInput')).props['onChangeText']('hi'));
    const send = findHost(r.root, byLabel('Send message (queued after the current turn)'));
    actSync(() => send.props['onLongPress']());
    expect(queryHost(r.root, byTestId('send-menu-interrupt'))).toBeNull();
    expect(queryHost(r.root, byTestId('send-menu-after-turn'))).not.toBeNull();
  });

  it('schedules the draft at the typed time, and a past time is an error', async () => {
    seed();
    const r = openMenu('remind me');
    pick(r, 'send-menu-schedule');
    const input = findHost(r.root, byTestId('snooze-sheet-custom-input'));
    actSync(() => input.props['onChangeText']('2020-01-01 09:00'));
    actSync(() => findHost(r.root, byTestId('snooze-sheet-custom-submit')).props['onPress']());
    expect(setLoop).not.toHaveBeenCalled();
    expect(toastText(useUiStore.getState().errors[0]!)).toContain('Choose a time');

    const future = new Date(Date.now() + 86_400_000);
    const pad = (n: number): string => String(n).padStart(2, '0');
    const typed = `${future.getFullYear()}-${pad(future.getMonth() + 1)}-${pad(future.getDate())} 09:00`;
    actSync(() => input.props['onChangeText'](typed));
    setLoop.mockResolvedValue({});
    await actAsync(() => {
      findHost(r.root, byTestId('snooze-sheet-custom-submit')).props['onPress']();
    });
    expect(setLoop).toHaveBeenCalledOnce();
    const [chatId, loop] = setLoop.mock.calls[0]!;
    expect(chatId).toBe('c1');
    expect(loop.message).toBe('remind me');
    expect(new Date(loop.at).getTime()).toBe(
      new Date(future.getFullYear(), future.getMonth(), future.getDate(), 9, 0).getTime(),
    );
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('');
  });

  it('adds the draft to the todo list instead of sending it', async () => {
    seed();
    setTodos.mockResolvedValue({});
    const r = openMenu('write docs');
    await actAsync(() => {
      findHost(r.root, byTestId('send-menu-todo')).props['onPress']();
    });
    expect(setTodos).toHaveBeenCalledWith('c1', [{ text: 'write docs', status: 'pending' }]);
    expect(submitSpy).not.toHaveBeenCalled();
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('');
  });

  it('keeps the draft and says so when the todo list refuses it', async () => {
    seed();
    setTodos.mockRejectedValue(new Error('nope'));
    const r = openMenu('write docs');
    await actAsync(() => {
      findHost(r.root, byTestId('send-menu-todo')).props['onPress']();
    });
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('write docs');
    expect(JSON.stringify(useUiStore.getState().errors)).toContain('nope');
  });
});
