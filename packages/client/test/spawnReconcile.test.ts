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
import { registerDelivery, registerPresenceEvents } from '../src/index.js';
import { harness } from './connection/support.js';
import { platformBase } from './memory.js';

const credential: CredentialPlatform = {
  load: () => 'c',
  renew: async () => ({ kind: 'renewed' }),
  ensureDeviceKey: async () => true,
  sign: () => null,
  refused: vi.fn(),
};

const spawn = { hostId: 'h1', folder: '/f', chatId: 'new1' };
const refuse = () =>
  vi
    .spyOn(api, 'createChat')
    .mockRejectedValue(
      new ApiError(400, 'x', { error: 'folder_not_found', message: 'host said no' }),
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

describe('a new chat held because its host is away', () => {
  it('is sent again when that host returns, and not when another does', async () => {
    const h = harness();
    registerPresenceEvents(h.conn);
    registerDelivery(h.conn);
    const socket = h.greeted();
    const create = vi
      .spyOn(api, 'createChat')
      .mockRejectedValue(new ApiError(503, 'x', { error: 'host_offline', message: 'away' }));
    await submitChange('chat.spawn', spawn);
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(outbox.list()[0]?.failure).toBeUndefined());
    socket.receive({ type: 'host.online', hostId: 'other' });
    expect(create).toHaveBeenCalledTimes(1);
    socket.receive({ type: 'host.online', hostId: 'h1' });
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    h.conn.close();
  });
});
