// lib/sendQueue.ts + the chatStore actions it drives (spec/15 § Composer →
// Attachments). The end-to-end behaviour — composer, transcript, Retry/× — is
// pinned in pendingUpload.integration.test.tsx; this covers the module's own
// contract and the edges a screen cannot reach.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { uploadAttachmentSpy, wsSend } = vi.hoisted(() => ({
  uploadAttachmentSpy: vi.fn(),
  wsSend: vi.fn(),
}));
vi.mock('../src/api/rest', () => ({ api: { uploadAttachment: uploadAttachmentSpy } }));
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: wsSend }) }));

import { useChatStore } from '../src/stores/chatStore';
import { useUiStore } from '../src/stores/uiStore';
import { useToolsStore } from '../src/stores/toolsStore';
import { deliveryTracker } from '../src/lib/deliveryTracker';
import {
  _resetSendQueue,
  cancelHeld,
  discardUpload,
  releaseHeld,
  retrySource,
  retryTurn,
  retryUpload,
  sendMessage,
} from '../src/lib/sendQueue';
import { toastText } from './helpers/errorTitle';

let submitSpy: ReturnType<typeof vi.spyOn>;

const file = (name: string) => ({
  key: `k-${name}`,
  uri: `file:///c/${name}`,
  name,
  mimeType: 'application/pdf',
  kind: 'file' as const,
});

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  _resetSendQueue();
  uploadAttachmentSpy.mockReset();
  wsSend.mockReset();
  submitSpy = vi.spyOn(deliveryTracker, 'submit').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe('sendMessage — how it is sent', () => {
  it('afterTurn rides to delivery, which puts it on the chat.input', () => {
    sendMessage('c1', 'later', [], { afterTurn: true });
    expect(submitSpy.mock.calls[0]![7]).toBe(true);
  });

  it('a plain send says nothing about afterTurn', () => {
    sendMessage('c1', 'now', []);
    expect(submitSpy.mock.calls[0]![7]).toBeFalsy();
  });

  it('interrupt promotes the turn once it has been handed to delivery', () => {
    const localId = sendMessage('c1', 'now!', [], { interrupt: true });
    expect(wsSend).toHaveBeenCalledWith({ type: 'chat.promote_request', chatId: 'c1', localId });
  });

  it('interrupt on a held turn promotes only when it is released', () => {
    const localId = sendMessage('c1', 'now!', [], { hold: true, interrupt: true });
    expect(wsSend).not.toHaveBeenCalled();
    releaseHeld('c1', localId);
    expect(wsSend).toHaveBeenCalledWith({ type: 'chat.promote_request', chatId: 'c1', localId });
  });
});

describe('sendMessage', () => {
  it('a text-only send is echoed and handed to delivery synchronously, like before', () => {
    const localId = sendMessage('c1', 'hello', []);
    expect(submitSpy).toHaveBeenCalledTimes(1);
    const [chatId, text, id, refs] = submitSpy.mock.calls[0]!;
    expect([chatId, text, id, refs]).toEqual(['c1', 'hello', localId, undefined]);
    const entry = useChatStore.getState().timelines['c1']![0]!;
    expect(entry.deliveryPending).toBe(true);
    expect(entry.upload).toBeUndefined();
    expect(entry.localAttachments).toBeUndefined();
  });

  it('two sends in the same millisecond get distinct localIds', () => {
    const a = sendMessage('c1', 'a', []);
    const b = sendMessage('c1', 'b', []);
    expect(a).not.toBe(b);
  });

  it('delivery goes through the socket and carries the Tools OFF set captured at send time', () => {
    vi.spyOn(useToolsStore.getState(), 'disabledFor').mockReturnValue(['Bash']);
    sendMessage('c1', 'x', []);
    const [, , , , send, disabled] = submitSpy.mock.calls[0]!;
    expect(disabled).toEqual(['Bash']);
    (send as (e: unknown) => void)({ type: 'chat.input' });
    expect(wsSend).toHaveBeenCalledWith({ type: 'chat.input' });
  });

  it('chains are per chat: an upload in one chat does not hold up another', () => {
    uploadAttachmentSpy.mockReturnValue(new Promise(() => {}));
    sendMessage('c1', 'slow', [file('a.pdf')]);
    sendMessage('c2', 'fast', []);
    expect(submitSpy.mock.calls.map((c) => c[1])).toEqual(['fast']);
  });
});

describe('held sends (pre-send check)', () => {
  it('is echoed now and handed to delivery only on release', () => {
    const localId = sendMessage('c1', 'hello', [], { hold: true });
    expect(useChatStore.getState().timelines['c1']![0]).toMatchObject({ content: 'hello' });
    expect(submitSpy).not.toHaveBeenCalled();
    releaseHeld('c1', localId);
    expect(submitSpy.mock.calls.map((c) => c[2])).toEqual([localId]);
  });

  it('a cancelled one leaves the stream, is never delivered, and the turn behind it still goes', () => {
    const first = sendMessage('c1', 'first', [], { hold: true });
    sendMessage('c1', 'second', []);
    expect(submitSpy).not.toHaveBeenCalled();
    cancelHeld('c1', first);
    expect(useChatStore.getState().timelines['c1']!.map((e) => e.content)).toEqual(['second']);
    expect(submitSpy.mock.calls.map((c) => c[1])).toEqual(['second']);
  });

  it('cancelling one whose upload is still running leaves the chain intact', async () => {
    uploadAttachmentSpy.mockResolvedValue({
      ref: { id: 'r', name: 'a.pdf', mimeType: 'application/pdf', kind: 'file' },
    });
    const held = sendMessage('c1', 'held', [file('a.pdf')], { hold: true });
    sendMessage('c1', 'other', []);
    cancelHeld('c1', held);
    await flush();
    expect(submitSpy.mock.calls.map((c) => c[1])).toEqual(['other']);
  });
});

describe('retryUpload / discardUpload', () => {
  it('Retry of a turn whose files are gone (app restarted) says so instead of doing nothing', () => {
    useChatStore.getState().appendLocalUserMessage('c1', 'old', 'L1', undefined, {
      localAttachments: [{ uri: 'file:///x', name: 'x', mimeType: 'text/plain', kind: 'file' }],
    });
    retryUpload('c1', 'L1');
    expect(toastText(useUiStore.getState().errors[0]!)).toBe('Files gone: Discard and resend');
    expect(uploadAttachmentSpy).not.toHaveBeenCalled();
  });

  it('× removes the turn, and a later Retry of it has nothing to upload', async () => {
    uploadAttachmentSpy.mockRejectedValue(new Error('nope'));
    const localId = sendMessage('c1', 'bye', [file('a.pdf')]);
    await flush();
    discardUpload('c1', localId);
    expect(useChatStore.getState().timelines['c1']).toEqual([]);
    retryUpload('c1', localId);
    expect(uploadAttachmentSpy).toHaveBeenCalledTimes(1);
  });

  it('a retried turn rejoins the chain at the back: a turn sent after the retry waits for it', async () => {
    let fail = true;
    const parked: Array<(v: unknown) => void> = [];
    uploadAttachmentSpy.mockImplementation(() =>
      fail ? Promise.reject(new Error('x')) : new Promise((resolve) => parked.push(resolve)),
    );
    const localId = sendMessage('c1', 'retried', [file('a.pdf')]);
    await flush();
    fail = false;
    retryUpload('c1', localId);
    sendMessage('c1', 'after', []);
    expect(submitSpy).not.toHaveBeenCalled();
    parked[0]!({ ref: { id: 'i', name: 'a.pdf', mimeType: 'application/pdf', kind: 'file' } });
    await flush();
    expect(submitSpy.mock.calls.map((c) => c[1])).toEqual(['retried', 'after']);
  });
});

describe('chatStore — outgoing-turn actions', () => {
  it('patchLocalMessage / removeLocalMessage ignore a chat or turn that is not there', () => {
    const before = useChatStore.getState().timelines;
    useChatStore.getState().patchLocalMessage('nope', 'L1', { content: 'x' });
    useChatStore.getState().removeLocalMessage('nope', 'L1');
    expect(useChatStore.getState().timelines).toBe(before);
    useChatStore.getState().appendLocalUserMessage('c1', 'hi', 'L1');
    useChatStore.getState().patchLocalMessage('c1', 'other', { content: 'x' });
    expect(useChatStore.getState().timelines['c1']![0]!.content).toBe('hi');
  });

  it('a same-text persisted turn from elsewhere never swallows a turn still uploading', () => {
    useChatStore.getState().appendLocalUserMessage('c1', 'same', 'L1', undefined, {
      localAttachments: [{ uri: 'file:///x', name: 'x', mimeType: 'text/plain', kind: 'file' }],
    });
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 5,
      role: 'user',
      content: 'same',
    });
    const list = useChatStore.getState().timelines['c1']!;
    expect(list).toHaveLength(2);
    const sending = list.find((e) => e.localId === 'L1');
    expect(sending?.upload).toEqual({ done: 0, total: 1, failed: false });
  });
});

describe('retryTurn', () => {
  const seed = (): void => {
    for (const [seq, role, content] of [
      [1, 'user', 'first'],
      [2, 'assistant', 'one'],
      [3, 'user', 'do the thing'],
      [4, 'assistant', 'done'],
      [5, 'user', 'later'],
    ] as const) {
      useChatStore.getState().applyEvent({
        type: 'chat.message',
        chatId: 'c1',
        seq,
        role,
        content,
      } as never);
    }
  };

  it('forks the conversation at the turn: fork_request, later turns dropped, no delivery', () => {
    seed();
    retryTurn('c1', { role: 'assistant', seq: 4 });
    expect(submitSpy).not.toHaveBeenCalled();
    expect(wsSend).toHaveBeenCalledTimes(1);
    expect(wsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'chat.fork_request',
        chatId: 'c1',
        seq: 3,
        message: 'do the thing',
      }),
    );
    expect(useChatStore.getState().timelines['c1']!.map((e) => e.seq)).toEqual([1, 2]);
  });

  it.each(['user', 'assistant'] as const)(
    'a %s entry absent from the timeline retries nothing: error, no fork, transcript kept',
    (role) => {
      seed();
      retryTurn('c1', { role, seq: 99 });
      expect(retrySource('c1', { role, seq: 99 })).toBeNull();
      expect(wsSend).not.toHaveBeenCalled();
      expect(useChatStore.getState().timelines['c1']!.length).toBe(5);
      expect(useUiStore.getState().errors.length).toBe(1);
    },
  );

  it('a send that throws says so and keeps the transcript', () => {
    seed();
    wsSend.mockImplementation(() => {
      throw new Error('socket closed');
    });
    retryTurn('c1', { role: 'user', seq: 3 });
    expect(useChatStore.getState().timelines['c1']!.length).toBe(5);
    expect(useUiStore.getState().errors.length).toBe(1);
  });
});

describe('outbox (a restart loses no turn)', () => {
  it('a turn waiting on an upload is restored and sent after a restart, text behind it too', async () => {
    const { _clearOutbox } = await import('../src/lib/outbox');
    _clearOutbox();
    let finish!: (v: unknown) => void;
    uploadAttachmentSpy.mockReturnValue(new Promise((r) => (finish = r)));
    sendMessage('c1', 'with file', [file('a.pdf')]);
    sendMessage('c1', 'text behind it', []);
    expect(submitSpy).not.toHaveBeenCalled();

    // The process dies: the in-memory queue is gone, the outbox is not.
    _resetSendQueue();
    useChatStore.getState()._reset();
    uploadAttachmentSpy.mockReset();
    uploadAttachmentSpy.mockResolvedValue({
      ref: { id: 'r1', name: 'a.pdf', mimeType: 'application/pdf', kind: 'file' },
    });
    const { restoreOutbox } = await import('../src/lib/sendQueue');
    restoreOutbox();
    await flush();

    expect(submitSpy.mock.calls.map((c) => c[1])).toEqual(['with file', 'text behind it']);
    void finish;
  });

  it('a turn the host acknowledged is not restored', async () => {
    const { _clearOutbox, storedTurns } = await import('../src/lib/outbox');
    _clearOutbox();
    submitSpy.mockRestore();
    const localId = sendMessage('c1', 'hello', []);
    expect(storedTurns()).toHaveLength(1);
    deliveryTracker.observe({ type: 'chat.input_ack', chatId: 'c1', localId } as never);
    expect(storedTurns()).toHaveLength(0);
    deliveryTracker.reset();
  });

  it('discarding a failed upload forgets it', async () => {
    const { _clearOutbox, storedTurns } = await import('../src/lib/outbox');
    _clearOutbox();
    uploadAttachmentSpy.mockRejectedValue(new Error('boom'));
    const localId = sendMessage('c1', 'x', [file('a.pdf')]);
    await flush();
    expect(storedTurns()).toHaveLength(1);
    discardUpload('c1', localId);
    expect(storedTurns()).toHaveLength(0);
  });
});
