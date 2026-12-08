// app/chats/[chatId].tsx — queued messages (spec/04 ## Message queueing,
// spec/15 § Chat detail): chip with place in line, always-visible promote (↑)
// and remove (×), tap-to-edit, and the queued block below the working indicator.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  renderRN,
  actSync,
  findHost,
  findAllHost,
  queryHost,
  byTestId,
  hasText,
} from './testUtils/render';
import { useChatStore } from '../src/stores/chatStore';
import { usePresenceStore } from '../src/stores/presenceStore';
import { useUiStore } from '../src/stores/uiStore';
import { getComposerDraft, clearComposerDraft } from '../src/lib/composerDraft';
import { __setLocalSearchParams } from './stubs/expo-router';
import { toastText } from './helpers/errorTitle';

vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    deleteChat: vi.fn(),
    pinChat: vi.fn(),
  },
}));
const sendMock = vi.fn();
vi.mock('../src/api/ws', () => ({
  getWs: () => ({
    send: sendMock,
    safeSend: vi.fn(),
    requestHistory: vi.fn(),
    reportFocus: vi.fn(),
    restoreFromCache: vi.fn(),
  }),
}));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));

let ChatDetailScreen: React.ComponentType;
const apply = (e: Parameters<ReturnType<typeof useChatStore.getState>['applyEvent']>[0]): void =>
  actSync(() => useChatStore.getState().applyEvent(e));
const queue = (
  localId: string,
  message: string,
  delivery?: { when: string; reason?: string; since: number },
): void =>
  apply({
    type: 'chat.queued',
    chatId: 'c1',
    localId,
    message,
    queueSeq: 1,
    ...(delivery ? { delivery } : {}),
  } as never);

beforeEach(async () => {
  vi.clearAllMocks();
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  clearComposerDraft('c1');
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHost('online');
  ChatDetailScreen = (await import('../app/chats/[chatId]')).default;
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'My Chat',
      folder: '~/p',
      chatStatus: { state: 'running', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ]);
  apply({ type: 'chat.message', chatId: 'c1', seq: 1, role: 'user', content: 'running turn' });
  __setLocalSearchParams({ chatId: 'c1' });
});

describe('queued messages on the chat screen', () => {
  it('names each queued turn Queued; the order is the position', () => {
    queue('A', 'first queued', { when: 'tool', since: 0 });
    queue('B', 'second queued', { when: 'turn', since: 0 });
    const r = renderRN(<ChatDetailScreen />);
    const badges = findAllHost(r.root, byTestId('queued-tools')).map(
      (b) => b.props.accessibilityLabel,
    );
    expect(badges).toEqual(['Queued', 'Queued']);
  });

  it('reads Queued from a server that states no delivery', () => {
    queue('A', 'first queued');
    queue('B', 'second queued');
    const r = renderRN(<ChatDetailScreen />);
    const badges = findAllHost(r.root, byTestId('queued-tools')).map(
      (b) => b.props.accessibilityLabel,
    );
    expect(badges).toEqual(['Queued', 'Queued']);
  });

  it('says what a held message waits on; a stuck one reads like any waiting one, with Send now, Edit and Remove', () => {
    queue('A', 'held', { when: 'held', reason: 'approval', since: 0 });
    queue('B', 'stuck', { when: 'stuck', since: Date.now() - 3 * 60_000 });
    const r = renderRN(<ChatDetailScreen />);
    expect(
      findAllHost(r.root, byTestId('queued-tools')).map((b) => b.props.accessibilityLabel),
    ).toEqual(['Waiting for your approval', 'Queued']);
    expect(
      findAllHost(r.root, byTestId('queued-edit')).map((b) => b.props.accessibilityLabel),
    ).toEqual(['Edit', 'Edit']);
    expect(
      findAllHost(r.root, byTestId('queued-promote')).map((b) => b.props.accessibilityLabel),
    ).toEqual(['Send now', 'Send now']);
    expect(
      findAllHost(r.root, byTestId('queued-remove')).map((b) => b.props.accessibilityLabel),
    ).toEqual(['Remove', 'Remove']);
  });

  it('reads as waiting for the host when the server holds the message for it', () => {
    queue('A', 'first queued', { when: 'held', reason: 'host_away', since: 1 });
    const r = renderRN(<ChatDetailScreen />);
    expect(
      findAllHost(r.root, byTestId('queued-tools')).map((b) => b.props.accessibilityLabel),
    ).toEqual(['Waiting for the host to come back']);
  });

  it('reads "Paused · out of credit" on the chip only when the server says the account is out', () => {
    apply({
      type: 'chat.state',
      chatId: 'c1',
      chatStatus: { state: 'failed', reason: 'out_of_credit', since: 0 },
      permissionMode: 'bypassPermissions',
      lastUpdated: 1,
    } as never);
    queue('A', 'first queued');
    const r = renderRN(<ChatDetailScreen />);
    expect(
      findAllHost(r.root, byTestId('queued-tools')).map((b) => b.props.accessibilityLabel),
    ).toEqual(['Paused · out of credit']);
  });

  it('asks the server to remove, and renumbers only when it dequeues', () => {
    queue('A', 'first queued');
    queue('B', 'second queued');
    const r = renderRN(<ChatDetailScreen />);
    actSync(() => findAllHost(r.root, byTestId('queued-remove'))[0]!.props.onPress());
    // Nothing is removed locally.
    expect(findAllHost(r.root, byTestId('queued-tools'))).toHaveLength(2);
    apply({ type: 'chat.dequeued', chatId: 'c1', localId: 'A', reason: 'cancelled' });
    expect(
      findAllHost(r.root, byTestId('queued-tools')).map((b) => b.props.accessibilityLabel),
    ).toEqual(['Queued']);
    expect(sendMock).toHaveBeenCalledWith({
      type: 'chat.unqueue_request',
      chatId: 'c1',
      localId: 'A',
    });
  });

  it('↑ sends chat.promote_request without touching the queue', () => {
    queue('A', 'first queued');
    queue('B', 'second queued');
    const r = renderRN(<ChatDetailScreen />);
    actSync(() => findAllHost(r.root, byTestId('queued-promote'))[1]!.props.onPress());
    expect(sendMock).toHaveBeenCalledWith({
      type: 'chat.promote_request',
      chatId: 'c1',
      localId: 'B',
    });
    expect(findAllHost(r.root, byTestId('queued-tools'))).toHaveLength(2);
  });

  it('keeps the live turn out of the queued block', () => {
    apply({ type: 'chat.message', chatId: 'c1', seq: 2, role: 'assistant', content: 'reply' });
    queue('A', 'queued');
    const r = renderRN(<ChatDetailScreen />);
    expect(findAllHost(r.root, byTestId('queued-tools'))).toHaveLength(1);
    expect(hasText(r.root, 'reply')).toBe(true);
    // the reply landed, so no working indicator despite the queued user turn after it
    expect(working(r)).toHaveLength(0);
  });

  it('draws the queued block below the working indicator', () => {
    queue('A', 'queued');
    const r = renderRN(<ChatDetailScreen />);
    const order = findAllHost(
      r.root,
      (i) =>
        i.props['accessibilityLabel'] === 'Claude is working' || i.props.testID === 'queued-tools',
    ).map((n) => n.props.testID ?? n.props.accessibilityLabel);
    expect(order).toEqual(['Claude is working', 'queued-tools']);
  });

  it('a queued turn dequeued as running loses its chip', () => {
    queue('A', 'queued');
    const r = renderRN(<ChatDetailScreen />);
    apply({ type: 'chat.dequeued', chatId: 'c1', localId: 'A', reason: 'running' });
    expect(queryHost(r.root, byTestId('queued-tools'))).toBeNull();
  });
});

const working = (r: ReturnType<typeof renderRN>) =>
  findAllHost(r.root, (i) => i.props['accessibilityLabel'] === 'Claude is working');

const openEditor = (r: ReturnType<typeof renderRN>): void =>
  actSync(() =>
    findAllHost(r.root, byTestId('message-body-user'))
      .find((n) => typeof n.props.onPress === 'function')!
      .props.onPress(),
  );

describe('editing a queued message', () => {
  it('tap opens the editor; Save sends chat.edit_queued_request', () => {
    queue('A', 'first queued');
    const r = renderRN(<ChatDetailScreen />);
    openEditor(r);
    expect(findHost(r.root, byTestId('queued-edit-input')).props.value).toBe('first queued');
    actSync(() => findHost(r.root, byTestId('queued-edit-input')).props.onChangeText('changed'));
    actSync(() => findHost(r.root, byTestId('queued-edit-save')).props.onPress());
    expect(sendMock).toHaveBeenCalledWith({
      type: 'chat.edit_queued_request',
      chatId: 'c1',
      localId: 'A',
      message: 'changed',
    });
    expect(queryHost(r.root, byTestId('queued-edit-input'))).toBeNull();
  });

  it('Cancel closes the editor and sends nothing', () => {
    queue('A', 'first queued');
    const r = renderRN(<ChatDetailScreen />);
    openEditor(r);
    actSync(() => findHost(r.root, byTestId('queued-edit-cancel')).props.onPress());
    expect(queryHost(r.root, byTestId('queued-edit-input'))).toBeNull();
    expect(sendMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'chat.edit_queued_request' }),
    );
    expect(sendMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'chat.unqueue_request' }),
    );
  });

  it('saving an empty edit removes the message', () => {
    queue('A', 'first queued');
    const r = renderRN(<ChatDetailScreen />);
    openEditor(r);
    actSync(() => findHost(r.root, byTestId('queued-edit-input')).props.onChangeText(''));
    actSync(() => findHost(r.root, byTestId('queued-edit-save')).props.onPress());
    expect(sendMock).toHaveBeenCalledWith({
      type: 'chat.unqueue_request',
      chatId: 'c1',
      localId: 'A',
    });
    // It leaves when the server dequeues it.
    expect(queryHost(r.root, byTestId('queued-tools'))).not.toBeNull();
    apply({ type: 'chat.dequeued', chatId: 'c1', localId: 'A', reason: 'cancelled' });
    expect(queryHost(r.root, byTestId('queued-tools'))).toBeNull();
  });

  it('a refused remove says why and the message stays', () => {
    queue('A', 'first queued');
    const r = renderRN(<ChatDetailScreen />);
    apply({
      type: 'chat.queue_refused',
      chatId: 'c1',
      localId: 'A',
      action: 'unqueue',
      reason: 'delivered',
    });
    expect(toastText(useUiStore.getState().errors[0]!)).toMatch(/can't be removed/);
    expect(queryHost(r.root, byTestId('queued-tools'))).not.toBeNull();
  });

  it('a refused edit says why and puts the edited text in the composer', () => {
    queue('A', 'first queued');
    const r = renderRN(<ChatDetailScreen />);
    openEditor(r);
    actSync(() => findHost(r.root, byTestId('queued-edit-input')).props.onChangeText('my edit'));
    actSync(() => findHost(r.root, byTestId('queued-edit-save')).props.onPress());
    apply({
      type: 'chat.queue_refused',
      chatId: 'c1',
      localId: 'A',
      action: 'edit',
      reason: 'delivered',
    });
    expect(toastText(useUiStore.getState().errors[0]!)).toMatch(/can't be edited/);
    expect(getComposerDraft('c1')).toBe('my edit');
  });

  it('an edit that loses the race goes to the composer with an error', () => {
    queue('A', 'first queued');
    const r = renderRN(<ChatDetailScreen />);
    openEditor(r);
    actSync(() => findHost(r.root, byTestId('queued-edit-input')).props.onChangeText('my edit'));
    apply({ type: 'chat.dequeued', chatId: 'c1', localId: 'A', reason: 'running' });
    expect(getComposerDraft('c1')).toBe('my edit');
    expect(toastText(useUiStore.getState().errors[0]!)).toMatch(/already sent/i);
    expect(queryHost(r.root, byTestId('queued-edit-input'))).toBeNull();
  });
});
