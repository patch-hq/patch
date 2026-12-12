// The one place that decides whether a turn ends failed (a permanent, named cause) or waits (a named reason).
import { describe, expect, it } from 'vitest';
import { decideFailure, type FailureFacts } from '../src/chat/failure.js';
import { harnessTraitsForModel } from '../src/harnesses.js';
import { CodexTurnError, codexPassing } from '../src/codexTranslate.js';
import { createLimitEventMemory, TurnFailedError } from '../src/providers/claude/limits.js';
import { PermissionModeDowngradedError } from '../src/providers/claude/permissions.js';
import { TurnContinuedError } from '../src/turnStopped.js';

const facts = (over: Partial<FailureFacts> = {}): FailureFacts => ({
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
  canWait: true,
  brokenTries: 0,
  reachable: async () => true,
  linkUp: false,
  ...over,
});

const err = (props: object = {}, message = 'x'): Error => Object.assign(new Error(message), props);
const rejected = { kind: 'rate_limit', status: 'rejected' };
const reset = { ...rejected, resetsAt: 5000 };
const noCredit = {
  accountOutOfCredit: true,
  failover: { failed: 'a', tried: new Set<string>(), next: () => 'b' },
};
const codexKind = (codexErrorInfo: unknown) =>
  new CodexTurnError('x', true, undefined, codexPassing({ codexErrorInfo }));
const claude = (msg: object) => {
  try {
    createLimitEventMemory().assertNotAnError(msg);
  } catch (e) {
    return e;
  }
  throw new Error('no failure was thrown');
};
const result = (api_error_status: number | null) => ({
  type: 'result',
  subtype: 'success',
  is_error: true,
  result: 'x',
  api_error_status,
});
const typed = (error: string) => ({ type: 'assistant', error, message: { content: [] } });

// [name, error, facts, verdict kind]
const table: Array<[string, unknown, Partial<FailureFacts>, string]> = [
  ['a stop the person pressed', err(), { stopStated: true }, 'stopped'],
  // permanent, named causes
  ['history cannot be written', err(), { historyFailure: err() }, 'history'],
  ['access revoked', err(), { credentialRejected: true }, 'credentialRejected'],
  [
    'invalid request: permission mode swapped',
    new PermissionModeDowngradedError('plan', 'auto'),
    {},
    'modeDowngraded',
  ],
  ['the provider refuses (HTTP 400)', claude(result(400)), {}, 'fail'],
  ['the provider refuses (HTTP 403)', claude(result(403)), {}, 'fail'],
  [
    'a request that is no longer wanted: an unknown model',
    claude(typed('invalid_request')),
    {},
    'fail',
  ],
  // just broken: nothing named it, so it is tried again, three times in all
  ['nothing named, the first failure', err(), {}, 'wait:broken'],
  ['nothing named, the second failure', err(), { brokenTries: 1 }, 'wait:broken'],
  ['nothing named, the third failure', err(), { brokenTries: 2 }, 'fail'],
  ['nothing named, on a turn that cannot wait', err(), { canWait: false }, 'fail'],
  ['the provider has lost the session', err({}, 'session not found'), {}, 'fail'],
  [
    'a passing cause on a turn that cannot wait',
    err({ code: 'ECONNRESET' }),
    { canWait: false },
    'fail',
  ],
  // waiting, with a reason
  ['the agent process went', new TurnContinuedError(), noCredit, 'continued'],
  [
    'no credit here, another account has some',
    new TurnFailedError('x', rejected),
    noCredit,
    'failover',
  ],
  [
    'a stated limit with a reset',
    new TurnFailedError('x', reset),
    { limit: reset, now: 1000 },
    'limitPark',
  ],
  [
    'a stated limit with no reset',
    new TurnFailedError('x', rejected),
    { limit: rejected },
    'limitPark',
  ],
  ['Claude: HTTP 529', claude(result(529)), {}, 'wait:outage'],
  ['Claude: typed server_error', claude(typed('server_error')), {}, 'wait:outage'],
  ['Codex: server overloaded', codexKind('serverOverloaded'), {}, 'wait:outage'],
  ['Codex: stream disconnected', codexKind({ responseStreamDisconnected: {} }), {}, 'wait:outage'],
  ['errno on the error', err({ code: 'ECONNRESET' }), {}, 'wait:outage'],
  [
    'errno on the cause (fetch)',
    new Error('fetch failed', { cause: { code: 'ENOTFOUND' } }),
    {},
    'wait:outage',
  ],
  [
    'Claude states a dead connection in words only',
    new TurnFailedError('API Error: Connection refused (ECONNREFUSED)', undefined),
    {},
    'wait:outage',
  ],
  ['the session aborted and nobody asked', err({ name: 'AbortError' }), {}, 'wait:outage'],
  [
    'nothing named, the provider does not answer',
    err(),
    { reachable: async () => false },
    'wait:network',
  ],
  [
    'nothing named, the provider does not answer but the server link is up',
    err(),
    { reachable: async () => false, linkUp: true },
    'wait:outage',
  ],
];

describe('the decision a failed turn gets', () => {
  it.each(table)('%s → %s', async (_name, error, over, kind) => {
    const { action } = await decideFailure(error, facts(over));
    expect(action.kind === 'wait' ? `wait:${action.cause}` : action.kind).toBe(kind);
  });

  it('keeps the details of a verdict: the reset it waits for, and a lost session', async () => {
    const parked = await decideFailure(
      new TurnFailedError('x', reset),
      facts({ limit: reset, now: 1000 }),
    );
    expect(parked.action).toMatchObject({ resumeAt: 5000 });
    const lost = await decideFailure(err({}, 'session not found'), facts());
    expect(lost.action).toMatchObject({ sessionInvalid: true });
  });

  it('asks whether the provider answers only for a failure that could pass', async () => {
    let asked = 0;
    const reachable = async (): Promise<boolean> => ++asked > 0;
    await decideFailure(err({ code: 'ECONNRESET' }), facts({ reachable }));
    await decideFailure(err(), facts({ stopStated: true, reachable }));
    await decideFailure(claude(result(400)), facts({ reachable }));
    expect(asked).toBe(1);
  });
});

describe('a failure nothing names', () => {
  it('is tagged unclassified when its tries are used up, and then fails', async () => {
    const plan = await decideFailure(
      err({}, 'something nobody has seen'),
      facts({ brokenTries: 2 }),
    );
    expect(plan.action).toMatchObject({ kind: 'fail', unclassified: true });
  });

  it.each([
    ['a provider refusal', claude(result(400))],
    ['a lost session', err({}, 'session not found')],
    ['a passing cause on a turn that cannot wait', err({ code: 'ECONNRESET' })],
  ])('is not tagged for %s', async (_name, error) => {
    const plan = await decideFailure(error, facts({ canWait: false }));
    expect(plan.action).toMatchObject({ kind: 'fail', unclassified: false });
  });
});
