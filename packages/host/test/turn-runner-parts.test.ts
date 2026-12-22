// The runner's three questions on their own: Q3 (`judge`) as a table, Q2 (`chooseWhatToSend`) over a ledger, the
// process-death cap, and the cost of many waiting turns.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ledger, messageUuid } from '../src/session/ledger.js';
import { judge, TurnRefused, type JudgeFacts } from '../src/chat/runner/outcome.js';
import { chooseWhatToSend, sessionHolds } from '../src/chat/runner/sessionHolds.js';
import { Runners } from '../src/chat/runner/runners.js';
import { MAX_PROCESS_DEATHS, TrackRunner } from '../src/chat/runner/trackRunner.js';
import { TurnFailedError } from '../src/providers/claude/limits.js';
import { HistoryWriteError } from '../src/chatLog.js';
import { TurnContinuedError } from '../src/turnStopped.js';
import type { RunAnswer } from '../src/availability/index.js';
import { limitError } from './limitErrors.js';

const MODEL = 'claude-fable-5-2';
const go = (accountId: string | undefined): RunAnswer => ({ kind: 'go', accountId });

function facts(over: Partial<JudgeFacts> & { after?: RunAnswer; reachable?: boolean } = {}) {
  const calls = {
    refusals: [] as string[],
    rejected: [] as string[],
    failures: [] as string[],
    forgot: 0,
    signedOut: 0,
  };
  const f: JudgeFacts = {
    model: MODEL,
    ranOn: 'a1',
    stopStated: false,
    historyFailure: undefined,
    availability: {
      noteRefusal: (id: string) => {
        calls.refusals.push(id);
        return true;
      },
      noteSignedOut: (id: string) => void calls.rejected.push(id),
      reachability: {
        noteFailure: async (origin: string) => {
          calls.failures.push(origin);
          return over.reachable ?? false;
        },
      },
    } as unknown as JudgeFacts['availability'],
    ask: async () => over.after ?? go('a2'),
    went: go('a1'),
    session: { has: () => true, forget: () => void calls.forgot++ },
    rejected: () => {
      calls.signedOut++;
      return { code: 'claude_oauth_missing' as const, message: 'sign in' };
    },
    ...over,
  };
  return { f, calls };
}

describe('Q3: what came back', () => {
  it.each([
    ['a stop that was stated', { stopStated: true }, new Error('x'), 'quiet'],
    ['a continue that cut the turn short', {}, new TurnContinuedError(), 'quiet'],
    ['a refusal the runner raised itself', {}, new TurnRefused('folder_missing', 'gone'), 'ends'],
    ['a failure nobody names', {}, new Error('something nobody named'), 'ends'],
    [
      'a refusal the provider states for good',
      {},
      new TurnFailedError('400', undefined, false, true),
      'ends',
    ],
  ] as const)('%s', async (_name, over, err, kind) => {
    const { f } = facts(over);
    expect((await judge(err, f)).kind).toBe(kind);
  });

  it('a failure nobody names is flagged unclassified, a provider refusal is not', async () => {
    expect(await judge(new Error('?'), facts().f)).toMatchObject({ unclassified: true });
    expect(
      await judge(new TurnFailedError('400', undefined, false, true), facts().f),
    ).not.toHaveProperty('unclassified');
  });

  it('a write failure of the chat history ends the turn with its own code', async () => {
    const err = new HistoryWriteError('c1', 'ENOSPC');
    expect(await judge(new Error('x'), facts({ historyFailure: err }).f)).toMatchObject({
      kind: 'ends',
      code: 'history_write_failed',
    });
  });

  it('a limit goes to the accounts, and the turn goes round again when they say something new', async () => {
    const { f, calls } = facts({ after: go('a2') });
    expect(await judge(limitError('limit'), f)).toEqual({ kind: 'again' });
    expect(calls.refusals).toEqual(['a1']);
  });

  it('a limit on no account at all is no one’s to hand off: it ends', async () => {
    const { f, calls } = facts({ ranOn: undefined });
    expect((await judge(limitError('limit'), f)).kind).toBe('ends');
    expect(calls.refusals).toEqual([]);
  });

  it('a hand-off that changes nothing fails loudly instead of going round for ever', async () => {
    const { f } = facts({ after: go('a1') });
    const v = await judge(limitError('limit'), f);
    expect(v).toMatchObject({ kind: 'ends', code: 'sdk_error' });
    expect((v as { message: string }).message).toContain('not tried again');
  });

  it('a wait that later passes and says go again is not a violation of that rule', async () => {
    const { f } = facts({ after: { kind: 'wait', reason: { kind: 'network' } } });
    expect(await judge(limitError('limit'), f)).toEqual({ kind: 'again' });
  });

  it('a rejected credential is told to Settings and handed to the account, and the turn asks again', async () => {
    const { f, calls } = facts({ after: { kind: 'wait', reason: { kind: 'network' } } });
    const v = await judge(new Error('authentication_error: invalid bearer token'), f);
    expect(v).toEqual({ kind: 'again' });
    expect(calls.rejected).toEqual(['a1']);
    expect(calls.signedOut).toBe(1);
  });

  it('a rejected credential on no account ends the turn with the rejection, leaving the chat idle', async () => {
    const { f, calls } = facts({ ranOn: undefined });
    const v = await judge(new Error('authentication_error: invalid bearer token'), f);
    expect(v).toMatchObject({ kind: 'ends', message: 'sign in', idle: true });
    expect(calls.signedOut).toBe(1);
  });

  it('a lost session is forgotten and ends the turn with its own code', async () => {
    const { f, calls } = facts();
    const v = await judge(new Error('No conversation found with session ID: s'), f);
    expect(v).toMatchObject({ kind: 'ends', code: 'claude_session_invalid' });
    expect(calls.forgot).toBe(1);
  });

  it('a passing provider failure goes to reachability, which decides', async () => {
    const passing = new TurnFailedError('503', undefined, true);
    const yes = facts({ reachable: true, after: { kind: 'wait', reason: { kind: 'network' } } });
    expect(await judge(passing, yes.f)).toEqual({ kind: 'again' });
    expect(yes.calls.failures).toHaveLength(1);
    const no = facts({ reachable: false });
    expect((await judge(passing, no.f)).kind).toBe('ends');
  });

  it('a permanent refusal never asks reachability', async () => {
    const { f, calls } = facts({ reachable: true });
    await judge(new TurnFailedError('400', undefined, false, true), f);
    expect(calls.failures).toEqual([]);
  });
});

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'runner-parts-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function ledgerWith(...states: Array<['a' | 'b' | 'c', 'accepted' | 'handed' | 'started']>) {
  const ledger = new Ledger(join(dir, 'session.json'), 'b0', () => 1);
  for (const [id, state] of states) {
    ledger.accept({ localId: id, uuid: messageUuid(id), mode: 'normal', content: id });
    if (state !== 'accepted') ledger.advance(messageUuid(id), state);
  }
  return ledger;
}

describe('Q2: what is sent', () => {
  const chat = { model: MODEL, sessionId: 's1' };

  it('continues what the provider took, once, and never sends it again', () => {
    const ledger = ledgerWith(['a', 'started'], ['b', 'accepted']);
    ledger.markTook();
    ledger.retry(ledger.in('started'));
    chooseWhatToSend(ledger, chat);
    expect(ledger.in('accepted').map((e) => e.localId)).toEqual(['continue:a', 'b']);
    expect(ledger.in('completed').map((e) => e.localId)).toEqual(['a']);
  });

  it('sends the original when the provider never took it', () => {
    const ledger = ledgerWith(['a', 'started']);
    ledger.retry(ledger.in('started'));
    chooseWhatToSend(ledger, chat);
    expect(ledger.in('accepted').map((e) => e.localId)).toEqual(['a']);
  });

  it('sends the original when the chat has no session to continue on, however much was taken', () => {
    const ledger = ledgerWith(['a', 'started']);
    ledger.markTook();
    ledger.retry(ledger.in('started'));
    chooseWhatToSend(ledger, { model: MODEL, sessionId: undefined });
    expect(ledger.in('accepted').map((e) => e.localId)).toEqual(['a']);
    expect(ledger.in('accepted')[0]!.took).toBeUndefined();
  });

  it('is never "cannot continue": every entry gets one of the two answers', () => {
    const ledger = ledgerWith(['a', 'started'], ['b', 'started']);
    ledger.markTook();
    ledger.retry(ledger.in('started'));
    expect(ledger.in('accepted').every((e) => sessionHolds(e, chat))).toBe(true);
    chooseWhatToSend(ledger, chat);
    expect(ledger.in('accepted')).toHaveLength(1);
  });

  it('a retried turn goes back ahead of what waited behind it, in its own order', () => {
    const ledger = ledgerWith(['a', 'started'], ['b', 'handed'], ['c', 'accepted']);
    ledger.retry(ledger.in('started'));
    ledger.requeueHanded();
    expect(ledger.in('accepted').map((e) => e.localId)).toEqual(['a', 'b', 'c']);
  });

  it('a withdrawn turn can be revived to go again, ahead of the rest', () => {
    const ledger = ledgerWith(['a', 'started'], ['b', 'accepted']);
    ledger.advance(messageUuid('a'), 'cancelled');
    expect(ledger.revive()?.localId).toBe('a');
    expect(ledger.in('accepted').map((e) => e.localId)).toEqual(['a', 'b']);
  });
});

describe('a process that dies under a turn', () => {
  function runner() {
    const refused: Error[] = [];
    const r = new TrackRunner(
      { chatState: { get: () => undefined }, accounts: { ranOn: new Map() } } as never,
      {
        chatId: 'c',
        branchId: 'b0',
        side: () => false,
        refuse: async (e: Error) => void refused.push(e),
      } as never,
    );
    return { r, refused };
  }
  const exit = { code: 1, signal: null };

  it('is carried on by a new process, with no wait, until the count is used up', async () => {
    const { r, refused } = runner();
    for (let i = 1; i < MAX_PROCESS_DEATHS; i++) expect(await r.died(exit)).toBe(true);
    expect(refused).toEqual([]);
    expect(await r.died({ ...exit, detail: 'ENOSPC' })).toBe(false);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toBeInstanceOf(TurnRefused);
    expect(refused[0]!.message).toContain('ENOSPC');
  });

  it('starts the count afresh when a turn completes', async () => {
    const { r, refused } = runner();
    for (let i = 1; i < MAX_PROCESS_DEATHS; i++) await r.died(exit);
    r.completed();
    for (let i = 1; i < MAX_PROCESS_DEATHS; i++) expect(await r.died(exit)).toBe(true);
    expect(refused).toEqual([]);
  });
});

describe('a thousand waiting turns', () => {
  it('cost one listener and one pass when an answer may have changed', () => {
    let listeners = 0;
    const runners = new Runners({
      onChange: () => {
        listeners++;
        return () => undefined;
      },
    });
    const kicked = vi.fn();
    for (let i = 0; i < 1000; i++) {
      runners.watch({ chatId: `c${i}`, kick: () => kicked(i) } as unknown as TrackRunner, true);
    }
    expect(listeners).toBe(1);
    runners.kickAll();
    expect(kicked).toHaveBeenCalledTimes(1000);
    runners.kickChat('c7');
    expect(kicked).toHaveBeenCalledTimes(1001);
    runners.dispose();
    runners.kickAll();
    expect(kicked).toHaveBeenCalledTimes(1001);
  });
});
