import { describe, expect, it } from 'vitest';
import { decideFailure, type FailureFacts } from '../src/chat/failure.js';
import { harnessTraitsForModel } from '../src/harnesses.js';
import { TurnContinuedError, TurnStoppedError } from '../src/turnStopped.js';

const facts = (over: Partial<FailureFacts> = {}): FailureFacts => ({
  errMsg: '',
  traits: harnessTraitsForModel(undefined),
  historyFailure: undefined,
  stopStated: false,
  limit: undefined,
  now: 0,
  limitBehaviour: 'other_account',
  hostOutOfCredit: false,
  accountOutOfCredit: false,
  failover: { failed: undefined, tried: new Set(), next: () => undefined },
  knownResets: [],
  credentialRejected: false,
  ...over,
});

describe('a turn whose agent process ended with no result or error', () => {
  it('is reported as stopped, with nothing parked, failed over or retried', () => {
    expect(decideFailure(new TurnStoppedError(), facts()).action).toEqual({ kind: 'turnStopped' });
  });

  it('is not hidden by an account that happens to look out of credit', () => {
    const plan = decideFailure(new TurnStoppedError(), facts({ accountOutOfCredit: true }));
    expect(plan.action).toEqual({ kind: 'turnStopped' });
  });

  it('still yields to a stop the user pressed', () => {
    expect(decideFailure(new TurnStoppedError(), facts({ stopStated: true })).action).toEqual({
      kind: 'stopped',
    });
  });
});

describe('a turn whose agent process went and is carried on', () => {
  it('ends quietly: nothing is reported, parked or failed over', () => {
    expect(
      decideFailure(new TurnContinuedError(), facts({ accountOutOfCredit: true })).action,
    ).toEqual({ kind: 'continued' });
  });
});
