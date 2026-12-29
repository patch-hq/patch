import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  configureClient,
  discardChange,
  outbox,
  spawnOutcome,
  submitChange,
  useChatStore,
  type CredentialPlatform,
} from '../src/index.js';
import { ApiError } from '../src/index.js';
import { platformBase } from './memory.js';

const credential: CredentialPlatform = {
  load: () => 'c',
  renew: async () => ({ kind: 'renewed' }),
  ensureDeviceKey: async () => true,
  sign: () => null,
  refused: vi.fn(),
};
const spawn = { chatId: 'n1', hostId: 'h1', folder: '/f' };

beforeEach(() => {
  configureClient({ ...platformBase, credential });
  useChatStore.getState()._reset();
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const e of outbox.list()) outbox.discard(e.kind === 'turn' ? e.chatId : e.lane, e.localId);
});

describe('how a new chat’s spawn ended', () => {
  it('is sent once the server has it, and when it was never there', async () => {
    expect(await spawnOutcome('none')).toEqual({ ok: true });
    vi.spyOn(api, 'createChat').mockResolvedValue({
      chatId: 'n1',
      folder: '/f',
      status: 'pending',
    });
    await submitChange('chat.spawn', spawn);
    expect(await spawnOutcome('n1')).toEqual({ ok: true });
  });

  it('is not sent, with the reason, when the server refused it', async () => {
    vi.spyOn(api, 'createChat').mockRejectedValue(
      new ApiError(400, 'no models', { error: 'no_model_catalogue', message: 'no models' }),
    );
    await submitChange('chat.spawn', spawn);
    const outcome = await spawnOutcome('n1');
    expect(outcome).toMatchObject({ ok: false });
    expect(outcome).toHaveProperty('detail', expect.stringContaining('no_model_catalogue'));
    expect(await spawnOutcome('n1')).toMatchObject({ ok: false });
  });

  it('a refusal that comes while it waits is told', async () => {
    let refuse!: (e: Error) => void;
    vi.spyOn(api, 'createChat').mockReturnValue(
      new Promise((_, reject) => {
        refuse = reject;
      }),
    );
    await submitChange('chat.spawn', spawn);
    const waiting = spawnOutcome('n1');
    refuse(new ApiError(400, 'no models', { error: 'no_model_catalogue', message: 'no models' }));
    expect(await waiting).toMatchObject({ ok: false });
  });

  it('a Discard is not a send', async () => {
    vi.spyOn(api, 'createChat').mockReturnValue(new Promise(() => undefined));
    await submitChange('chat.spawn', spawn);
    const waiting = spawnOutcome('n1');
    discardChange('n1', outbox.inLane('n1')[0]!.localId);
    expect(await waiting).toEqual({ ok: false, discarded: true });
  });

  it('is sent when the server takes it while it waits', async () => {
    let take!: (v: { chatId: string; folder: string; status: 'pending' }) => void;
    vi.spyOn(api, 'createChat').mockReturnValue(
      new Promise((resolve) => {
        take = resolve;
      }),
    );
    await submitChange('chat.spawn', spawn);
    const waiting = spawnOutcome('n1');
    take({ chatId: 'n1', folder: '/f', status: 'pending' });
    expect(await waiting).toEqual({ ok: true });
  });
});
