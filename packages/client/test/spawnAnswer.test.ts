import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  configureClient,
  observeSpawnAnswer,
  spawnOutcome,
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
  refused: vi.fn(),
};
const spawn = { chatId: 'n1', hostId: 'h1', folder: '/f' };
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const spawned = { type: 'chat.spawned', chatId: 'n1' } as never;
const refused = {
  type: 'chat.error',
  chatId: 'n1',
  error: { code: 'no_model_catalogue', message: 'no models' },
} as never;

beforeEach(() => {
  configureClient({ ...platformBase, credential });
  useChatStore.getState()._reset();
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const e of outbox.list()) outbox.discard(e.kind === 'turn' ? e.chatId : e.lane, e.localId);
});

describe('a new chat the server holds for its host', () => {
  it('is not done until the host says it has the chat', async () => {
    vi.spyOn(api, 'createChat').mockResolvedValue({ chatId: 'n1', folder: '/f', status: 'held' });
    await submitChange('chat.spawn', spawn);
    await settle();
    expect(outbox.inLane('n1')).toHaveLength(1);
    observeSpawnAnswer(spawned);
    await vi.waitFor(() => expect(outbox.inLane('n1')).toHaveLength(0));
  });

  it('is not sent when the host refuses it after the server took it, and says why', async () => {
    vi.spyOn(api, 'createChat').mockResolvedValue({ chatId: 'n1', folder: '/f', status: 'held' });
    await submitChange('chat.spawn', spawn);
    await settle();
    observeSpawnAnswer(refused);
    await vi.waitFor(() => expect(outbox.inLane('n1')[0]?.failure?.stage).toBe('send'));
    expect(outbox.inLane('n1')[0]?.failure?.detail).toContain('no_model_catalogue');
  });

  it('keeps the first message behind it, not sent, until the person sends it again or discards it', async () => {
    vi.spyOn(api, 'createChat').mockResolvedValue({ chatId: 'n1', folder: '/f', status: 'held' });
    await submitChange('chat.spawn', spawn);
    await outbox.enqueue({
      chatId: 'n1',
      text: 'hello',
      files: [],
      disabledTools: [],
    });
    await settle();
    observeSpawnAnswer(refused);
    await vi.waitFor(() => expect(outbox.inLane('n1').some((e) => e.failure)).toBe(true));
    expect(
      outbox
        .inLane('n1')
        .map((e) => e.kind)
        .sort(),
    ).toEqual(['change', 'turn']);
  });

  it('a confirmed spawn is done at once, as before', async () => {
    vi.spyOn(api, 'createChat').mockResolvedValue({
      chatId: 'n1',
      folder: '/f',
      status: 'pending',
    });
    await submitChange('chat.spawn', spawn);
    await vi.waitFor(() => expect(outbox.inLane('n1')).toHaveLength(0));
  });

  it('another chat’s answer, and any other error, change nothing', async () => {
    vi.spyOn(api, 'createChat').mockResolvedValue({ chatId: 'n1', folder: '/f', status: 'held' });
    await submitChange('chat.spawn', spawn);
    await settle();
    observeSpawnAnswer({ type: 'chat.spawned', chatId: 'other' } as never);
    observeSpawnAnswer({
      type: 'chat.error',
      chatId: 'n1',
      error: { code: 'internal', message: 'x' },
    } as never);
    observeSpawnAnswer({ type: 'chat.state', chatId: 'n1' } as never);
    observeSpawnAnswer({
      type: 'chat.error',
      error: { code: 'no_model_catalogue', message: 'x' },
    } as never);
    observeSpawnAnswer({
      type: 'chat.error',
      chatId: 'none',
      error: { code: 'no_model_catalogue', message: 'x' },
    } as never);
    await settle();
    expect(outbox.inLane('n1')).toHaveLength(1);
    expect(outbox.inLane('n1')[0]?.failure).toBeUndefined();
  });
});

describe('how a new chat’s spawn ended', () => {
  it('is sent once the change has left the outbox, and when it was never there', async () => {
    expect(await spawnOutcome('none')).toEqual({ ok: true });
    vi.spyOn(api, 'createChat').mockResolvedValue({
      chatId: 'n1',
      folder: '/f',
      status: 'pending',
    });
    await submitChange('chat.spawn', spawn);
    expect(await spawnOutcome('n1')).toEqual({ ok: true });
  });

  it('is not sent, with the reason, when it failed', async () => {
    vi.spyOn(api, 'createChat').mockResolvedValue({ chatId: 'n1', folder: '/f', status: 'held' });
    await submitChange('chat.spawn', spawn);
    const outcome = spawnOutcome('n1');
    await settle();
    observeSpawnAnswer(refused);
    expect(await outcome).toMatchObject({
      ok: false,
      detail: expect.stringContaining('no_model_catalogue'),
    });
    expect(await spawnOutcome('n1')).toMatchObject({ ok: false });
  });

  it('is not sent, with no detail, when the hour runs out before the host answers', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(api, 'createChat').mockResolvedValue({ chatId: 'n1', folder: '/f', status: 'held' });
      await submitChange('chat.spawn', spawn);
      const outcome = spawnOutcome('n1');
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 1000);
      expect(await outcome).toMatchObject({ ok: false, detail: null });
    } finally {
      vi.useRealTimers();
    }
  });
});
