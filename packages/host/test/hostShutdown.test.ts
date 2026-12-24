// A stop the host chose tells the server why, so its chats read updating, not offline.
import { describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { installShutdown, type HostShutdownDeps } from '../src/hostShutdown.js';

async function stopFor(
  updating: boolean,
  steps: string[] = [],
  close: () => Promise<void> = async () => undefined,
): Promise<WireEvent[]> {
  const sent: WireEvent[] = [];
  const { shutdown } = installShutdown({
    hostId: 'h1',
    logger: { info: vi.fn(), error: vi.fn() } as never,
    lifecycle: {
      close: async () => {
        await close();
        steps.push('closed');
      },
    } as never,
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
    noteFinished: () => steps.push('finished'),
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

  it('marks the stop finished last, after everything has closed', async () => {
    const steps: string[] = [];
    await stopFor(false, steps);
    expect(steps).toEqual(['closed', 'finished']);
  });

  it('does not mark it finished when a step fails', async () => {
    const steps: string[] = [];
    await expect(
      stopFor(false, steps, async () => {
        throw new Error('stuck');
      }),
    ).rejects.toThrow('stuck');
    expect(steps).toEqual([]);
  });
});
