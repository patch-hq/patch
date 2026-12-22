import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  api,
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
  refused: vi.fn(),
};

const spawn = { hostId: 'h1', folder: '/f', chatId: 'new1' };
const refuse = () =>
  vi
    .spyOn(api, 'createChat')
    .mockRejectedValue(
      new ApiError(400, 'x', { error: 'daemon_unavailable', message: 'host not known' }),
    );
const hostSpawned = () =>
  useChatStore
    .getState()
    .applyEvent({ type: 'chat.spawned', hostId: 'h1', chatId: 'new1', folder: '/f' });

beforeEach(() => {
  configureClient({ ...platformBase, credential });
  useChatStore.getState()._reset();
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const e of outbox.list()) outbox.discard(e.kind === 'turn' ? e.chatId : e.lane, e.localId);
});

describe('a new chat the server turns out to have', () => {
  it('is not left as not sent when the chat arrives after the refusal', async () => {
    refuse();
    await submitChange('chat.spawn', spawn);
    await vi.waitFor(() => expect(outbox.list()[0]?.failure).toBeDefined());
    hostSpawned();
    expect(outbox.list()).toHaveLength(0);
  });

  it('is not marked not sent when the chat arrived before the refusal', async () => {
    let refusal!: () => void;
    vi.spyOn(api, 'createChat').mockImplementation(
      () => new Promise((_, reject) => (refusal = () => reject(new ApiError(400, 'x', null)))),
    );
    await submitChange('chat.spawn', spawn);
    hostSpawned();
    refusal();
    await vi.waitFor(() => expect(outbox.list()).toHaveLength(0));
  });

  it('is cleared when the device starts with the refusal stored and the chat listed', async () => {
    refuse();
    await submitChange('chat.spawn', spawn);
    await vi.waitFor(() => expect(outbox.list()[0]?.failure).toBeDefined());
    useChatStore
      .getState()
      .hydrate([{ chatId: 'new1', folder: '/f', hostId: 'h1', lastUpdated: 1 } as never]);
    expect(outbox.list()).toHaveLength(0);
  });
});
