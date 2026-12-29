// app/chats/[chatId].tsx — queued messages (spec/04 ## Message queueing,
// spec/15 § Chat detail): full-width dashed bubble with nothing beside it, Send now /
// Edit / Remove on long-press, tap-to-edit, and the queued block below the working indicator.

import { useActiveChatStore } from '../src/stores/activeChatStore';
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
import {
  useChatStore,
  usePresenceStore,
  getComposerDraft,
  clearComposerDraft,
} from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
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
  useChatStore.getState().show('c1');
  useUiStore.setState({ errors: [] });
  clearComposerDraft('c1');
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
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
  useActiveChatStore.getState().setActiveChat('c1');
});

const QUEUED_HINT = /\. Long-press to (send now, )?edit or remove$/;
const queuedBodies = (r: ReturnType<typeof renderRN>) =>
  findAllHost(
    r.root,
    (i) =>
      i.props.testID === 'message-body-user' &&
      typeof i.props.accessibilityHint === 'string' &&
      QUEUED_HINT.test(i.props.accessibilityHint),
  );
const queuedLabels = (r: ReturnType<typeof renderRN>): string[] =>
  queuedBodies(r).map((b) => (b.props.accessibilityHint as string).replace(QUEUED_HINT, ''));
/** Long-press the nth queued message and return the labels its sheet leads with. */
const longPressQueued = (r: ReturnType<typeof renderRN>, n: number): void =>
  actSync(() => queuedBodies(r)[n]!.props.onLongPress());
const sheetItem = (r: ReturnType<typeof renderRN>, id: string) =>
  queryHost(r.root, byTestId(`message-action-${id}`));

describe('queued messages on the chat screen', () => {
  it('names each queued turn Queued; the order is the position', () => {
    queue('A', 'first queued', { when: 'tool', since: 0 });
    queue('B', 'second queued', { when: 'turn', since: 0 });
    const r = renderRN(<ChatDetailScreen />);
    expect(queuedLabels(r)).toEqual(['Queued', 'Queued']);
  });

  it('reads Queued from a server that states no delivery', () => {
    queue('A', 'first queued');
    queue('B', 'second queued');
    const r = renderRN(<ChatDetailScreen />);
    expect(queuedLabels(r)).toEqual(['Queued', 'Queued']);
  });

  it('says what a held message waits on; a stuck one reads like any waiting one, with Send now, Edit and Remove', () => {
    queue('A', 'held', { when: 'held', reason: 'approval', since: 0 });
    queue('B', 'stuck', { when: 'stuck', since: Date.now() - 3 * 60_000 });
    const r = renderRN(<ChatDetailScreen />);
    expect(queuedLabels(r)).toEqual(['Waiting for your approval', 'Queued']);
    for (const n of [0, 1]) {
      longPressQueued(r, n);
      expect(hasText(sheetItem(r, 'promote')!, 'Send now')).toBe(true);
      expect(hasText(sheetItem(r, 'queued-edit')!, 'Edit')).toBe(true);
      expect(hasText(sheetItem(r, 'remove')!, 'Remove')).toBe(true);
      expect(sheetItem(r, 'copy')).not.toBeNull();
      actSync(() =>
        findHost(r.root, (i) => i.props.accessibilityLabel === 'Dismiss').props.onPress(),
      );
    }
  });

  it('puts nothing beside a queued bubble', () => {
    queue('A', 'first queued');
    const r = renderRN(<ChatDetailScreen />);
    for (const id of ['queued-tools', 'queued-promote', 'queued-edit', 'queued-remove']) {
      expect(queryHost(r.root, byTestId(id))).toBeNull();
    }
    expect(queuedBodies(r)[0]!.props.style).toMatchObject({ borderStyle: 'dashed' });
  });

  it('a sent message keeps the plain sheet with no queue actions', () => {
    const r = renderRN(<ChatDetailScreen />);
    actSync(() =>
      findAllHost(r.root, byTestId('message-body-user'))
        .find((n) => typeof n.props.onLongPress === 'function')!
        .props.onLongPress(),
    );
    expect(sheetItem(r, 'copy')).not.toBeNull();
    expect(sheetItem(r, 'promote')).toBeNull();
    expect(sheetItem(r, 'remove')).toBeNull();
  });

  it('Edit from the sheet opens the inline editor', () => {
    queue('A', 'first queued');
    const r = renderRN(<ChatDetailScreen />);
    longPressQueued(r, 0);
    actSync(() => sheetItem(r, 'queued-edit')!.props.onPress());
    expect(findHost(r.root, byTestId('queued-edit-input')).props.value).toBe('first queued');
    expect(sheetItem(r, 'copy')).toBeNull();
  });

  it('says a message held for an away host once, in its delivery line, so the chip only says Queued', () => {
    queue('A', 'first queued', { when: 'held', reason: 'host_away', since: 1 });
    const r = renderRN(<ChatDetailScreen />);
    expect(queuedLabels(r)).toEqual(['Queued']);
  });

  it.each(['host_away', 'memory'])('offers no Send now while held for %s', (reason) => {
    queue('A', 'first queued', { when: 'held', reason, since: 1 });
    const r = renderRN(<ChatDetailScreen />);
    longPressQueued(r, 0);
    expect(sheetItem(r, 'promote')).toBeNull();
    expect(sheetItem(r, 'queued-edit')).not.toBeNull();
    expect(sheetItem(r, 'remove')).not.toBeNull();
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
    expect(queuedLabels(r)).toEqual(['Paused · out of credit']);
  });

  it('asks the server to remove, and renumbers only when it dequeues', async () => {
    queue('A', 'first queued');
    queue('B', 'second queued');
    const r = renderRN(<ChatDetailScreen />);
    longPressQueued(r, 0);
    actSync(() => sheetItem(r, 'remove')!.props.onPress());
    // Nothing is removed locally.
    expect(queuedBodies(r)).toHaveLength(2);
    apply({ type: 'chat.dequeued', chatId: 'c1', localId: 'A', reason: 'cancelled' });
    expect(queuedLabels(r)).toEqual(['Queued']);
    await vi.waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith({
        type: 'chat.unqueue_request',
        chatId: 'c1',
        localId: 'A',
      }),
    );
  });

  it('Send now sends chat.promote_request without touching the queue', async () => {
    queue('A', 'first queued');
    queue('B', 'second queued');
    const r = renderRN(<ChatDetailScreen />);
    longPressQueued(r, 1);
    actSync(() => sheetItem(r, 'promote')!.props.onPress());
    await vi.waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith({
        type: 'chat.promote_request',
        chatId: 'c1',
        localId: 'B',
      }),
    );
    expect(queuedBodies(r)).toHaveLength(2);
  });

  it('keeps the live turn out of the queued block', () => {
    apply({ type: 'chat.message', chatId: 'c1', seq: 2, role: 'assistant', content: 'reply' });
    queue('A', 'queued');
    const r = renderRN(<ChatDetailScreen />);
    expect(queuedBodies(r)).toHaveLength(1);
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
        i.props['accessibilityLabel'] === 'Claude is working' ||
        (i.props.testID === 'message-body-user' &&
          QUEUED_HINT.test(String(i.props.accessibilityHint))),
    ).map((n) => n.props.accessibilityLabel ?? 'queued');
    expect(order).toEqual(['Claude is working', 'queued']);
  });

  it('a queued turn dequeued as running loses its chip', () => {
    queue('A', 'queued');
    const r = renderRN(<ChatDetailScreen />);
    apply({ type: 'chat.dequeued', chatId: 'c1', localId: 'A', reason: 'running' });
    expect(queuedBodies(r)).toHaveLength(0);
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
  it('tap opens the editor; Save sends chat.edit_queued_request', async () => {
    queue('A', 'first queued');
    const r = renderRN(<ChatDetailScreen />);
    openEditor(r);
    expect(findHost(r.root, byTestId('queued-edit-input')).props.value).toBe('first queued');
    actSync(() => findHost(r.root, byTestId('queued-edit-input')).props.onChangeText('changed'));
    actSync(() => findHost(r.root, byTestId('queued-edit-save')).props.onPress());
    await vi.waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith({
        type: 'chat.edit_queued_request',
        chatId: 'c1',
        localId: 'A',
        message: 'changed',
      }),
    );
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

  it('saving an empty edit removes the message', async () => {
    queue('A', 'first queued');
    const r = renderRN(<ChatDetailScreen />);
    openEditor(r);
    actSync(() => findHost(r.root, byTestId('queued-edit-input')).props.onChangeText(''));
    actSync(() => findHost(r.root, byTestId('queued-edit-save')).props.onPress());
    await vi.waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith({
        type: 'chat.unqueue_request',
        chatId: 'c1',
        localId: 'A',
      }),
    );
    // It leaves when the server dequeues it.
    expect(queuedBodies(r)).toHaveLength(1);
    apply({ type: 'chat.dequeued', chatId: 'c1', localId: 'A', reason: 'cancelled' });
    expect(queuedBodies(r)).toHaveLength(0);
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
    expect(queuedBodies(r)).toHaveLength(1);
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
