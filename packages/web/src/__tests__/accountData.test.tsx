// Whose data is on this browser (spec/12 § Whose data it is). A refused session loses the credential and
// nothing else; the account is left only by signing out or by signing in as a different account, and then
// everything of the first is gone before the second can read or send anything.

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NOT_CONNECTED_MESSAGE,
  deliveryPlatform,
  outbox,
  useComposerDraftStore,
  usePresenceStore,
  type ChatRow,
} from '@patch/client';

vi.mock('../api/rest.js', () => ({
  api: {
    me: vi.fn().mockResolvedValue({ surface: { surfaceId: 's', label: 'L' } }),
    revoke: vi.fn(),
  },
}));

import { pairCredential, signOutQuestion } from '../lib/accountData.js';
import { recordingStore } from '../lib/recordingStore.js';
import { loadCredential, saveCredential } from '../lib/credential.js';
import { endRejectedSession } from '../lib/rejectedSession.js';
import { forgetAccountOnDevice } from '../lib/forgetAccountOnDevice.js';
import { putBlob, getBlob } from '../lib/outboxBlobs.js';
import { saveChatList, loadChatList, __resetChatListCacheForTests } from '../lib/chatListCache.js';
import { __resetCacheForTests } from '../lib/transcriptCache.js';
import { AccountDeviceRow } from '../routes/settings/AccountRows.js';
import { useUiStore } from '../stores/uiStore.js';

const jwt = (sub: string): string =>
  `h.${btoa(JSON.stringify({ sub, surface_id: `s-${sub}`, surface_kind: 'web' }))}.s`;
const turn = { chatId: 'c1', text: 'unsent words', files: [], disabledTools: [] };
const outboxKeys = (): string[] =>
  Object.keys(window.localStorage).filter((k) => k.startsWith('outbox/'));

let sent: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  __resetChatListCacheForTests();
  __resetCacheForTests();
  window.localStorage.clear();
  window.sessionStorage.clear();
  usePresenceStore.setState({ connection: 'offline' });
  sent = vi.fn();
  vi.spyOn(deliveryPlatform(), 'send').mockImplementation((event) => {
    if (usePresenceStore.getState().connection !== 'connected')
      throw new Error(NOT_CONNECTED_MESSAGE);
    sent(event);
    if (event.type === 'chat.input') queueMicrotask(() => outbox.ack(event.chatId, event.localId));
  });
  await pairCredential(jwt('A'));
});
afterEach(() => {
  for (const e of outbox.turns()) outbox.discard(e.chatId, e.localId);
  vi.restoreAllMocks();
});

async function leaveSomethingUnsent(): Promise<void> {
  await outbox.enqueue(turn);
  useComposerDraftStore.getState().setDraft('c1', 'a draft');
  window.localStorage.setItem('patch.task-drafts.v1', '{"c1":{"queued":["t"],"typed":""}}');
  await putBlob('k1', new File(['x'], 'a.png'));
  await saveChatList([{ chatId: 'c1', status: 'active', lastUpdated: 1 } as unknown as ChatRow]);
}

async function connect(): Promise<void> {
  usePresenceStore.setState({ connection: 'connected' });
  await outbox.resume();
  outbox.reconnected();
}

describe('a session the server refuses', () => {
  it('forgets the credential and the copies of the server, and keeps what the person made', async () => {
    await leaveSomethingUnsent();
    await endRejectedSession('unauthenticated', () => undefined);
    expect(loadCredential()).toBeNull();
    expect(outbox.list()).toHaveLength(1);
    expect(outboxKeys()).toHaveLength(1);
    expect(window.localStorage.getItem('patch.task-drafts.v1')).not.toBeNull();
    expect(Object.keys(window.localStorage).some((k) => k.startsWith('patch.composerDraft:'))).toBe(
      true,
    );
    expect(await getBlob('k1')).toBeDefined();
    expect(await loadChatList()).toBeNull();
  });

  it('sends the unsent message when the same account signs in again', async () => {
    await leaveSomethingUnsent();
    await endRejectedSession('unauthenticated', () => undefined);
    await pairCredential(jwt('A'));
    await connect();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent.mock.calls[0]![0]).toMatchObject({ type: 'chat.input', message: 'unsent words' });
  });

  it('gives a different account nothing of the first, and sends nothing of it', async () => {
    await leaveSomethingUnsent();
    await endRejectedSession('unauthenticated', () => undefined);
    await pairCredential(jwt('B'));
    expect(outbox.list()).toHaveLength(0);
    expect(outboxKeys()).toHaveLength(0);
    expect(useComposerDraftStore.getState().drafts).toEqual({});
    expect(window.localStorage.getItem('patch.task-drafts.v1')).toBeNull();
    expect(await getBlob('k1')).toBeUndefined();
    expect(await loadChatList()).toBeNull();
    await connect();
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).not.toHaveBeenCalled();
  });

  it('keeps what describes the browser when another account signs in', async () => {
    window.localStorage.setItem('patch.layout.sidebarWidth', '300');
    await pairCredential(jwt('B'));
    expect(window.localStorage.getItem('patch.layout.sidebarWidth')).toBe('300');
  });
});

describe('leaving by hand', () => {
  it('sweeps the account on sign-out, so the next one finds nothing', async () => {
    await leaveSomethingUnsent();
    await forgetAccountOnDevice();
    expect(outbox.list()).toHaveLength(0);
    expect(outboxKeys()).toHaveLength(0);
    expect(await getBlob('k1')).toBeUndefined();
    await pairCredential(jwt('A'));
    expect(outbox.list()).toHaveLength(0);
  });

  it('says how many unsent messages the sign-out would lose, and says nothing of it with none', async () => {
    const confirm = vi.fn().mockResolvedValue(false);
    useUiStore.setState({ confirm });
    render(<AccountDeviceRow />);
    fireEvent.click(screen.getByTestId('deactivate-surface'));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0]![0].message).not.toMatch(/unsent/);
    await outbox.enqueue(turn);
    fireEvent.click(screen.getByTestId('deactivate-surface'));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    expect(confirm.mock.calls[1]![0].message).toMatch(/1 unsent message or change will be lost/);
  });
});

describe('a second tab', () => {
  it('reloads when the account in the other tab changes, and not when only its credential is renewed', async () => {
    const reload = vi.fn();
    const { watchOtherTabs } = await import('../lib/accountData.js');
    const stop = watchOtherTabs(reload);
    const at = (newValue: string | null) => {
      if (newValue === null) window.localStorage.removeItem('patch.credential.v1');
      else window.localStorage.setItem('patch.credential.v1', newValue);
      window.dispatchEvent(new StorageEvent('storage', { key: 'patch.credential.v1', newValue }));
    };
    at(jwt('A'));
    expect(reload).not.toHaveBeenCalled();
    at(jwt('B'));
    expect(reload).toHaveBeenCalledTimes(1);
    at(null);
    expect(reload).toHaveBeenCalledTimes(2);
    stop();
    at(null);
    expect(reload).toHaveBeenCalledTimes(2);
    saveCredential(jwt('A'));
  });
});

describe('recordings kept in this browser', () => {
  const keepRecording = async (id: string, landed = false): Promise<void> => {
    await recordingStore.create({
      id,
      accountId: 'A',
      startedAt: 1,
      target: { kind: 'composer', id: 'c1', label: 'Chat' },
      sendAfter: false,
      landed,
    });
    await recordingStore.append(id, new Int16Array(16000));
  };
  afterEach(async () => {
    await recordingStore.clear();
  });

  it('are counted in the sign-out question when their words have not landed', async () => {
    await keepRecording('r1');
    await keepRecording('r2', true);
    expect(await signOutQuestion('It is removed.')).toBe(
      'It is removed. 1 recording not yet turned into words will be lost.',
    );
  });

  it('that cannot be counted are said, and the question is still asked', async () => {
    const all = vi
      .spyOn(recordingStore, 'all')
      .mockRejectedValueOnce(new Error('storage unreadable'));
    useUiStore.setState({ errors: [] });
    expect(await signOutQuestion('It is removed.')).toBe(
      'It is removed. The recordings on this device could not be counted.',
    );
    expect(JSON.stringify(useUiStore.getState().errors)).toContain('storage unreadable');
    all.mockRestore();
  });

  it('go with the account on sign-out', async () => {
    await keepRecording('r1');
    await forgetAccountOnDevice();
    expect(await recordingStore.all()).toEqual([]);
  });

  it('go when a different account signs in, and stay when the same one does', async () => {
    await keepRecording('r1');
    await pairCredential(jwt('A'));
    expect(await recordingStore.all()).toHaveLength(1);
    await pairCredential(jwt('B'));
    expect(await recordingStore.all()).toEqual([]);
  });

  it('stay when the session is refused', async () => {
    await keepRecording('r1');
    await endRejectedSession('unauthenticated', () => undefined);
    expect(await recordingStore.all()).toHaveLength(1);
  });
});
