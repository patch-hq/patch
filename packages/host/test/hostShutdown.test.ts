// A stop the host chose tells the server why, so its chats read updating, not offline.
import { describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { installShutdown, type HostShutdownDeps } from '../src/hostShutdown.js';

async function stopFor(updating: boolean): Promise<WireEvent[]> {
  const sent: WireEvent[] = [];
  const { shutdown } = installShutdown({
    hostId: 'h1',
    logger: { info: vi.fn(), error: vi.fn() } as never,
    lifecycle: { close: async () => undefined } as never,
    homeLock: { release: vi.fn() } as never,
    daemon: {
      beginShutdown: vi.fn(),
      events: { flush: vi.fn() },
      startup: { trimLiveChats: vi.fn() },
    } as never,
    send: (e) => sent.push(e),
    updating: () => updating,
    stopHealth: vi.fn(),
    noteShutdown: vi.fn(),
    dispose: vi.fn(),
  } satisfies HostShutdownDeps);
  await shutdown();
  return sent;
}

describe('host shutdown', () => {
  it('says it is going for an update when the installer is what stopped it', async () => {
    expect(await stopFor(true)).toEqual([
      { type: 'host.restarting', hostId: 'h1', reason: 'update' },
    ]);
  });

  it('says it is restarting for any other stop', async () => {
    expect(await stopFor(false)).toEqual([
      { type: 'host.restarting', hostId: 'h1', reason: 'restart' },
    ]);
  });
});
