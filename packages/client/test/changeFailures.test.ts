// One rule for why a change did not go: "not now" is held until the link or its host changes; a refusal says the
// plain sentence from errorCopy, and the server's own words only as its detail.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { notSentDetail, notSentReason, Refused, TryLater } from '@patch/outbox';
import {
  ApiError,
  api,
  asOutboxFailure,
  noAnswer,
  outbox,
  submitChange,
  hostReturned,
} from '../src/index.js';
import { memory, wire } from './memory.js';

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const flush = async (): Promise<void> => {
  await settle();
  await settle();
};

afterEach(() => {
  vi.restoreAllMocks();
  for (const e of outbox.list()) outbox.discard(e.kind === 'turn' ? e.chatId : e.lane, e.localId);
  memory.clear();
});

describe('asOutboxFailure', () => {
  it.each([
    'daemon_unavailable',
    'daemon_timeout',
    'host_offline',
    'host_timeout',
    'host_restarting',
    'device_offline',
    'device_timeout',
  ])('holds a change the server answered with %s', (code) => {
    expect(asOutboxFailure(new ApiError(503, code, { error: code }), 'host')).toBeInstanceOf(
      TryLater,
    );
  });

  it('turns a refusal into the errorCopy sentence with the raw code and message as detail', () => {
    const out = asOutboxFailure(
      new ApiError(400, 'x', { error: 'folder_not_found', message: 'no such dir: /x' }),
      'spawn',
    );
    expect(out).toBeInstanceOf(Refused);
    expect(out.message).toBe('Folder not found');
    expect((out as Refused).detail).toBe('folder_not_found: no such dir: /x');
  });

  it('never uses the server text as the reason, whatever the code', () => {
    const out = asOutboxFailure(
      new ApiError(400, 'x', { error: 'weird', message: "This chat's host is not known" }),
      'host',
    );
    expect(out.message).toBe('Host refused');
    expect((out as Refused).detail).toContain("This chat's host is not known");
    expect(asOutboxFailure(new ApiError(400, 'x', { error: 'weird' }), 'spawn').message).toBe(
      'Couldn’t start chat',
    );
  });

  it('says the same for an error that is not an ApiError, and does not hold when it cannot', () => {
    const out = asOutboxFailure(new Error('socket hang up'), 'host');
    expect(out.message).toBe('Host refused');
    expect((out as Refused).detail).toBe('socket hang up');
    const upload = asOutboxFailure(
      new ApiError(503, 'x', { error: 'daemon_timeout' }),
      'host',
      false,
    );
    expect(upload).toBeInstanceOf(Refused);
    expect(upload.message).toBe('Host not answering');
  });
});

describe('a change in the outbox', () => {
  it('a new chat whose request got no answer is held, not refused, and is made when the link returns', async () => {
    const createChat = vi
      .spyOn(api, 'createChat')
      .mockRejectedValueOnce(noAnswer(new TypeError('Network request failed')))
      .mockResolvedValue({ chatId: 'n1', folder: '/f', status: 'pending' });
    await submitChange('chat.spawn', { chatId: 'n1', hostId: 'h1', folder: '/f' });
    await flush();
    expect(outbox.list()).toHaveLength(1);
    expect(outbox.list()[0]!.failure).toBeUndefined();
    outbox.reconnected();
    await flush();
    expect(createChat).toHaveBeenCalledTimes(2);
    expect(outbox.list()).toHaveLength(0);
  });

  const lane = 'chat-tl';
  const pin = () => submitChange('chat.pin', { chatId: lane, pinned: true });

  it('is held when the server says try later, and sent again when its host returns', async () => {
    const pinChat = vi
      .spyOn(api, 'pinChat')
      .mockRejectedValueOnce(
        new ApiError(503, 'x', { error: 'daemon_unavailable', message: 'down' }),
      )
      .mockResolvedValue(undefined as never);
    const id = await pin();
    await flush();
    const held = outbox.get(lane, id)!;
    expect(held.failure).toBeUndefined();
    expect(pinChat).toHaveBeenCalledTimes(1);
    hostReturned.emit('h1');
    outbox.reconnected();
    await flush();
    expect(pinChat).toHaveBeenCalledTimes(2);
    expect(outbox.get(lane, id)).toBeUndefined();
  });

  it('is not sent, with the plain sentence and the server text as detail, when refused', async () => {
    vi.spyOn(api, 'pinChat').mockRejectedValue(
      new ApiError(400, 'x', { error: 'chat_not_found', message: 'raw server words' }),
    );
    const id = await pin();
    await flush();
    const entry = outbox.get(lane, id)!;
    expect(notSentReason(entry)).toBe('Chat not found');
    expect(notSentDetail(entry)).toBe('chat_not_found: raw server words');
  });

  it('says an upload that the server refused in plain words, never its message', async () => {
    wire.uploadError = new ApiError(503, 'x', {
      error: 'daemon_timeout',
      message: 'internal timeout',
    });
    try {
      await outbox.enqueue({
        chatId: 'chat-up',
        text: 'hi',
        disabledTools: [],
        files: [{ key: 'k', name: 'f.txt', mimeType: 'text/plain', kind: 'file' }],
      });
      await flush();
      const entry = outbox.turns().find((t) => t.chatId === 'chat-up')!;
      expect(notSentReason(entry)).toBe('Host not answering');
      expect(notSentDetail(entry)).toBe('daemon_timeout: internal timeout');
    } finally {
      wire.uploadError = null;
    }
  });
});
