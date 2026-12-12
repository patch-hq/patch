import { describe, expect, it, vi } from 'vitest';
import { SideTurns, type SideTurnsHost } from '../src/chat/sideTurns.js';
import { TurnControl } from '../src/turnControl.js';

function setup() {
  const turnControl = new TurnControl<never>();
  const sent: Array<{ input: Record<string, unknown>; message: string }> = [];
  const stopped: string[] = [];
  const chatStops: string[] = [];
  const host = {
    chatState: { require: () => ({}) },
    metaStore: {
      read: () => ({
        activeBranchId: 'b0',
        branches: [{ branchId: 'b0' }, { branchId: 'b1' }, { branchId: 'b2' }],
      }),
    },
    turnControl,
    parks: { cancelBranchWait: () => undefined },
    branches: {
      graph: () => ({
        branches: [{ branchId: 'b0' }, { branchId: 'b1' }, { branchId: 'b2' }],
        activeBranchId: 'b0',
      }),
      consumeSendBacks: vi.fn(() => 'REMINDER '),
    },
    stopChat: async (chatId: string) => void chatStops.push(chatId),
    sessionTurns: {
      send: async (input: Record<string, unknown>, message: string) =>
        void sent.push({ input, message }),
      stop: async (_chatId: string, branchId: string) => void stopped.push(branchId),
    },
  } as unknown as SideTurnsHost;
  return { sides: new SideTurns(host), turnControl, sent, stopped, chatStops };
}

describe('SideTurns', () => {
  it('hands a message to the branch’s own session, behind the conclusions owed to it', async () => {
    const { sides, sent } = setup();
    await sides.send({ chatId: 'c', branchId: 'b1', message: 'one', localId: 'l1' });
    expect(sent).toEqual([
      {
        input: { chatId: 'c', branchId: 'b1', message: 'one', localId: 'l1' },
        message: 'REMINDER one',
      },
    ]);
  });

  it('refuses a branch the chat does not have', async () => {
    const { sides, sent } = setup();
    await expect(
      sides.send({ chatId: 'c', branchId: 'nope', message: 'one', localId: 'l1' }),
    ).rejects.toThrow(/no branch nope/);
    expect(sent).toEqual([]);
  });

  it('stops a branch: its end is stated, and its session withdraws what it holds', async () => {
    const { sides, turnControl, stopped } = setup();
    turnControl.begin('c', new AbortController(), 'b1');
    await sides.stop('c', 'b1', 'other');
    expect(stopped).toEqual(['b1']);
    expect(turnControl.stated('c', 'b1')).toEqual({ cause: 'stopped', stoppedBy: 'other' });
  });

  it('cancelling the chat stops every branch but its own', async () => {
    const { sides, stopped, chatStops } = setup();
    await sides.cancelAll('c');
    expect(stopped.sort()).toEqual(['b1', 'b2']);
    expect(chatStops).toEqual([]);
  });

  it('stopping the chat stops the other branches first, then the chat’s own turn', async () => {
    const { sides, stopped, chatStops } = setup();
    await sides.stopAll('c', 'user');
    expect(stopped.sort()).toEqual(['b1', 'b2']);
    expect(chatStops).toEqual(['c']);
  });
});
