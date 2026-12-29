import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { LiveChatState } from '../src/live-chat-state.js';
import { SurfaceFrames, type SurfaceFramesDeps } from '../src/ws/surface-frames/index.js';

const logger = pino({ level: 'silent' });

/** A server just restarted: the roster knows the chat and its host, no row is held yet. */
function setup() {
  const row = { chatId: 'chat-1', hostId: 'host-1' };
  const chatState = new LiveChatState({
    roster: { get: async (id: string) => (id === 'chat-1' ? row : undefined) } as never,
    logger,
  });
  const seen: { type: string; held: string | undefined }[] = [];
  const note = (event: WireEvent): void => {
    seen.push({ type: event.type, held: chatState.held('chat-1')?.hostId });
  };
  const frames = new SurfaceFrames({
    logger,
    registry: { isRegisteredHost: () => true, registeredHostIds: () => ['host-1'] },
    chatState,
    hostLink: { send: (_s: string, e: WireEvent) => (note(e), true), hostId: () => null },
    serverQueue: { enqueue: (_s: string, e: WireEvent) => (note(e), true), dropMachine: () => {} },
    presence: { setFocus: () => {} },
    connections: { sendToSurface: vi.fn() },
    voiceTrustedDevices: () => [],
    refuseAway: () => ({ error: 'host_offline', message: '', hostId: '' }),
  } as unknown as SurfaceFramesDeps);
  const conn = {
    surfaceId: 's1',
    surfaceKind: 'mobile',
    accountId: 'a',
    watchedChats: new Set<string>(),
  } as never;
  return { frames, conn, seen, chatState };
}

describe('a surface frame about a registered chat the server has not loaded', () => {
  it('finds the chat in the persisted index before any handler reads it', async () => {
    const { frames, conn, seen } = setup();
    frames.handle(conn, { type: 'chat.focus_change', chatId: 'chat-1' }, logger);
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toEqual({ type: 'chat.focus_change', held: 'host-1' });
  });

  it('keeps the frames of one chat in arrival order', async () => {
    const { frames, conn, seen } = setup();
    const input = (localId: string): WireEvent => ({
      type: 'chat.input',
      chatId: 'chat-1',
      message: localId,
      localId,
    });
    frames.handle(conn, input('a'), logger);
    frames.handle(conn, { type: 'chat.focus_change', chatId: 'chat-1' }, logger);
    frames.handle(conn, input('b'), logger);
    await vi.waitFor(() => expect(seen).toHaveLength(3));
    expect(seen.map((s) => s.type)).toEqual(['chat.input', 'chat.focus_change', 'chat.input']);
    expect(seen.every((s) => s.held === 'host-1')).toBe(true);
  });
});

describe('a stop handed to a host', () => {
  it('is remembered as unanswered before anything else runs, so a host that dies at once is still reported', async () => {
    const order: string[] = [];
    const row = { chatId: 'chat-1', hostId: 'host-1' };
    const chatState = new LiveChatState({
      roster: { get: async () => row } as never,
      logger,
    });
    const frames = new SurfaceFrames({
      logger,
      registry: { isRegisteredHost: () => true, registeredHostIds: () => ['host-1'] },
      chatState,
      hostLink: {
        send: () => {
          order.push('sent');
          queueMicrotask(() => order.push('host gone'));
          return true;
        },
        hostId: () => null,
      },
      hostPresence: { noteUnanswered: () => order.push('noted') },
      serverQueue: { dropMachine: () => {} },
      connections: { sendToSurface: vi.fn() },
    } as unknown as SurfaceFramesDeps);
    const conn = {
      surfaceId: 's1',
      surfaceKind: 'mobile',
      accountId: 'a',
      watchedChats: new Set<string>(),
    } as never;
    frames.handle(conn, { type: 'chat.stop_request', chatId: 'chat-1' }, logger);
    await vi.waitFor(() => expect(order).toHaveLength(3));
    expect(order).toEqual(['sent', 'noted', 'host gone']);
  });
});
