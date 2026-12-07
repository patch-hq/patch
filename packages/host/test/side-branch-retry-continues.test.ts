// A side branch's failed turn is retried like the chat's own: when the provider had
// already taken its message the retry is one Continue, not the message again.
import { describe, expect, it } from 'vitest';
import { SideTurns } from '../src/chat/sideTurns.js';
import { TurnRun } from '../src/chat/turnRun.js';

function retried(acknowledged: boolean) {
  const queued: Array<{ message: string; fork?: unknown }> = [];
  const side = new SideTurns({
    turnControl: { requeueFirst: (_c: string, _t: string, turn: never) => queued.push(turn) },
  } as never);
  const run = new TurnRun(
    {
      chatId: 'c1',
      message: 'the question',
      localId: 'L1',
      track: { branchId: 'b1' },
      fork: { throughNativeId: 'n1' },
    } as never,
    {} as never,
  );
  run.acknowledged = acknowledged;
  side.retry(run, 10_000);
  return queued[0]!;
}

describe('a side branch turn retried after a failure', () => {
  it('sends the message again when the provider never took it', () => {
    expect(retried(false)).toMatchObject({
      message: 'the question',
      fork: { throughNativeId: 'n1' },
    });
  });

  it('continues instead when the provider took it, and does not fork again', () => {
    const turn = retried(true);
    expect(turn.message).toBe('Continue');
    expect(turn.fork).toBeUndefined();
  });
});
