// A stop the host chose tells the server why, so its chats read updating, not offline.
import { describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { createLifecycle } from '../src/hostLifecycle.js';
import { installShutdown, type HostShutdownDeps } from '../src/hostShutdown.js';

async function stopFor(
  updating: boolean,
  steps: string[] = [],
  opts: { closing?: () => Promise<unknown> | unknown; flush?: () => void } = {},
): Promise<WireEvent[]> {
  const sent: WireEvent[] = [];
  const lifecycle = createLifecycle({ budgetMs: 20 });
  lifecycle.own('link', 'transport', async () => {
    await opts.closing?.();
    steps.push('closed');
  });
  const { shutdown } = installShutdown({
    hostId: 'h1',
    logger: { info: vi.fn(), error: vi.fn() } as never,
    lifecycle,
    homeLock: { release: vi.fn() } as never,
    daemon: {
      beginShutdown: vi.fn(),
      events: { flush: opts.flush ?? vi.fn() },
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

  const boom = (): never => {
    throw new Error('disk full');
  };
  it.each([
    ['a step fails', { closing: boom }],
    ['a step is abandoned', { closing: () => new Promise(() => undefined) }],
    ['the history log cannot be written', { flush: boom }],
  ])('does not mark it finished when %s', async (_what, opts) => {
    const steps: string[] = [];
    await stopFor(false, steps, opts);
    expect(steps).not.toContain('finished');
  });
});
