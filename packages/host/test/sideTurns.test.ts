import { describe, expect, it, vi } from 'vitest';
import { SideTurns, type SideTurnsHost } from '../src/chat/sideTurns.js';
import type { TurnRequest } from '../src/chat/turnRequest.js';
import { SIDE_TRACK_POLICY, type TurnRun } from '../src/chat/turnRun.js';
import { TurnControl } from '../src/turnControl.js';

function setup() {
  const turnControl = new TurnControl<TurnRun>();
  const log: string[] = [];
  const ran: TurnRequest[] = [];
  let release: (() => void) | undefined;
  const host = {
    chatState: { require: () => ({}) },
    metaStore: {
      read: () => ({ activeBranchId: 'b0', branches: [{ branchId: 'b0' }, { branchId: 'b1' }] }),
    },
    events: { emit: (e: { type: string }) => log.push(e.type) },
    turnControl,
    branches: {
      graph: () => ({
        branches: [{ branchId: 'b0' }, { branchId: 'b1', name: 'named' }],
        activeBranchId: 'b0',
      }),
      consumeSendBacks: () => '',
      generateName: vi.fn(),
    },
    browser: { closeForChat: () => log.push('browser.close') },
    runQuery: async (req: TurnRequest) => {
      ran.push(req);
      log.push(`turn:${req.message}:lane=${turnControl.isRunning('c', 'b1')}`);
      await new Promise<void>((r) => (release = r));
      return true;
    },
    stopChat: async () => undefined,
  } as unknown as SideTurnsHost;
  return { sides: new SideTurns(host), turnControl, log, ran, release: () => release?.() };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('SideTurns', () => {
  it('runs a turn on the branch with the side policy', async () => {
    const { sides, ran, release } = setup();
    const done = sides.send({ chatId: 'c', branchId: 'b1', message: 'one', localId: 'l1' });
    await tick();
    release();
    await done;
    expect(ran[0]).toMatchObject({ track: { branchId: 'b1' }, policy: SIDE_TRACK_POLICY });
  });

  it('keeps the branch running between queued turns and closes the browser once, after the line closes', async () => {
    const { sides, turnControl, log, release } = setup();
    const done = sides.send({ chatId: 'c', branchId: 'b1', message: 'one', localId: 'l1' });
    await tick();
    await sides.send({ chatId: 'c', branchId: 'b1', message: 'two', localId: 'l2' });
    expect(log).toContain('chat.queued');
    release();
    await tick();
    // Between the two turns nothing else held the branch, yet it is still running.
    expect(turnControl.isRunning('c', 'b1')).toBe(true);
    expect(log.filter((l) => l === 'browser.close')).toEqual([]);
    release();
    await done;
    expect(turnControl.isRunning('c', 'b1')).toBe(false);
    expect(log.filter((l) => l === 'browser.close')).toEqual(['browser.close']);
    expect(log.filter((l) => l.startsWith('turn:'))).toEqual([
      'turn:one:lane=true',
      'turn:two:lane=true',
    ]);
  });

  it('keeps the browser open while the chat is still running its own turn', async () => {
    const { sides, turnControl, log, release } = setup();
    turnControl.begin('c', new AbortController());
    const done = sides.send({ chatId: 'c', branchId: 'b1', message: 'one', localId: 'l1' });
    await tick();
    release();
    await done;
    expect(log).not.toContain('browser.close');
  });

  it('cancelling the chat empties the branch queue and stops its turn', async () => {
    const { sides, turnControl, log, release } = setup();
    const done = sides.send({ chatId: 'c', branchId: 'b1', message: 'one', localId: 'l1' });
    await tick();
    await sides.send({ chatId: 'c', branchId: 'b1', message: 'two', localId: 'l2' });
    turnControl.begin('c', new AbortController(), 'b1');
    sides.cancelAll('c');
    expect(turnControl.stated('c', 'b1')).toEqual({ cause: 'stopped', stoppedBy: 'other' });
    expect(log).toContain('chat.dequeued');
    release();
    await done;
  });

  it('a stop ends the wait of a retry, which then does not run', async () => {
    const { sides, turnControl, ran, release } = setup();
    const done = sides.send({ chatId: 'c', branchId: 'b1', message: 'one', localId: 'l1' });
    await tick();
    sides.retry({ chatId: 'c', track: 'b1', prompt: 'one', localId: 'l1' } as never, 60_000);
    release();
    await tick();
    expect(turnControl.isRunning('c', 'b1')).toBe(true);
    sides.stop('c', 'b1', 'user');
    await done;
    expect(ran).toHaveLength(1);
  });
});
