import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  newRow,
  ApiError,
  api,
  changeLanded,
  configureClient,
  outbox,
  submitChange,
  useChatStore,
  type CredentialPlatform,
} from '../src/index.js';
import { platformBase } from './memory.js';

const credential: CredentialPlatform = {
  load: () => 'c',
  renew: async () => ({ kind: 'renewed' }),
  ensureDeviceKey: async () => true,
  sign: () => null,
  refused: vi.fn(),
};

beforeEach(() => {
  configureClient({ ...platformBase, credential });
  useChatStore.getState()._reset();
  useChatStore.getState().adoptRow(newRow('c1', 'h1', '/f'));
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const e of outbox.list()) outbox.discard(e.kind === 'turn' ? e.chatId : e.lane, e.localId);
});

describe('a change the server takes', () => {
  it('says so with the answer it was given', async () => {
    const answer = { ok: true, cancelled: { watches: 1 } };
    vi.spyOn(api, 'archiveChat').mockResolvedValue(answer as never);
    const landed = vi.fn();
    const off = changeLanded.subscribe(landed);
    await submitChange('chat.archive', { chatId: 'c1', archived: true });
    await vi.waitFor(() => expect(landed).toHaveBeenCalled());
    expect(landed).toHaveBeenCalledWith({
      name: 'chat.archive',
      body: { chatId: 'c1', archived: true },
      answer,
      gone: false,
    });
    off();
  });

  it('removes the chat when the server says it no longer exists, and does not keep the change', async () => {
    vi.spyOn(api, 'pinChat').mockRejectedValue(
      new ApiError(404, 'chat not found: c1', { error: 'chat not found: c1', code: 'not_found' }),
    );
    const landed = vi.fn();
    const off = changeLanded.subscribe(landed);
    await submitChange('chat.pin', { chatId: 'c1', pinned: true });
    await vi.waitFor(() => expect(useChatStore.getState().chats['c1']).toBeUndefined());
    expect(landed).toHaveBeenCalledWith(expect.objectContaining({ name: 'chat.pin', gone: true }));
    await vi.waitFor(() =>
      expect(outbox.list().filter((e) => e.kind === 'change' && e.name === 'chat.pin')).toEqual([]),
    );
    off();
  });

  it('a bare 404, which a proxy can send, keeps the chat and says not sent', async () => {
    useChatStore
      .getState()
      .hydrate([{ chatId: 'c1', hostId: 'h', name: 'x', folder: '/f' } as never]);
    vi.spyOn(api, 'pinChat').mockRejectedValue(new ApiError(404, 'HTTP 404', null));
    await submitChange('chat.pin', { chatId: 'c1', pinned: true });
    await vi.waitFor(() => expect(outbox.list()[0]?.failure?.stage).toBe('send'));
    expect(useChatStore.getState().chats['c1']).toBeDefined();
  });

  it('a delete whose first answer was lost is done when the repeat finds nothing there', async () => {
    vi.spyOn(api, 'deleteJob').mockRejectedValue(
      new ApiError(404, 'job not found', { error: 'job not found', code: 'not_found' }),
    );
    await submitChange('job.delete', { id: 'j1' });
    await vi.waitFor(() => expect(outbox.list()).toEqual([]));
  });

  it('a delete refused with a bare 404 is not done', async () => {
    vi.spyOn(api, 'deleteJob').mockRejectedValue(new ApiError(404, 'HTTP 404', null));
    await submitChange('job.delete', { id: 'j1' });
    await vi.waitFor(() => expect(outbox.list()[0]?.failure?.stage).toBe('send'));
  });

  it('keeps any other refusal as not sent, with a plain reason', async () => {
    vi.spyOn(api, 'pinChat').mockRejectedValue(
      new ApiError(400, 'bad', { error: 'bad', message: 'cannot pin' }),
    );
    await submitChange('chat.pin', { chatId: 'c1', pinned: true });
    await vi.waitFor(() =>
      expect(outbox.list()[0]?.failure).toEqual({
        stage: 'send',
        message: 'Host refused',
        detail: 'bad: cannot pin',
      }),
    );
    expect(useChatStore.getState().chats['c1']).toBeDefined();
  });
});

describe('the report of a call that ended on this device', () => {
  const ended = (endedAt = Date.now()) => ({
    chatId: 'c1',
    callId: 'k1',
    startedAt: 1,
    endedAt,
    usage: { stt: {}, tts: {} },
  });

  it('is kept while no host takes it, is not counted as unsent, and goes when one is back', async () => {
    const send = vi
      .spyOn(api, 'directCallEnded')
      .mockRejectedValueOnce(new ApiError(503, 'x', { error: 'host_offline' }))
      .mockResolvedValue({ ok: true });
    await submitChange('call.ended', ended());
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(outbox.list()).toHaveLength(1);
    expect(outbox.stats(false)).toMatchObject({ waiting: 0, notSent: 0 });
    outbox.reconnected();
    await vi.waitFor(() => expect(outbox.list()).toEqual([]));
    expect(send).toHaveBeenCalledTimes(2);
    // Prompt: the server's own clock says when it ended.
    expect(send.mock.calls[1]![0]).toEqual({
      chatId: 'c1',
      callId: 'k1',
      startedAt: 1,
      usage: { stt: {}, tts: {} },
    });
  });

  it('says when the call ended if it is sent late', async () => {
    const send = vi.spyOn(api, 'directCallEnded').mockResolvedValue({ ok: true });
    const at = Date.now() - 10 * 60_000;
    await submitChange('call.ended', ended(at));
    await vi.waitFor(() => expect(outbox.list()).toEqual([]));
    expect(send.mock.calls[0]![0]).toMatchObject({ endedAt: at });
  });

  it('is let go when the server refuses it', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(api, 'directCallEnded').mockRejectedValue(new ApiError(404, 'chat not found', null));
    await submitChange('call.ended', ended());
    await vi.waitFor(() => expect(outbox.list()).toEqual([]));
    expect(said).toHaveBeenCalled();
  });
});
