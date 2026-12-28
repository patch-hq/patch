// A failure that states when it lifts parks until then, whatever its wording,
// and a blocked chat says which routing strategy is in force.
//
// The park path (auto-resume on) already emitted no `chat.error` at all. With it
// OFF the same failure fell through to the generic tail, which put the
// provider's whole sentence into `chat.error`, into `chat_state.lastError` and
// into `meta.json` — from where it reached the transcript, `patch_peek` and the
// run log of every job whose chat died on it. Reported twice, once in patch's
// words and once in Anthropic's.

import { describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { TurnFailedError } from '../src/providers/claude/limits.js';
import { limitError } from './limitErrors.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { lastFacts, lastOwed } from './serverView.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const NOW = 1_700_000_000_000;
const RESETS_AT = NOW + 3 * 3_600_000;
/** A limit stated as prose only, with no reset instant anywhere in it. */
const NO_RESET_SENTENCE =
  'Claude Code returned an error result: You have hit your usage limit for this account.';

/** Throws on the first run; succeeds after that, so a re-send is observable. */
function failingBackend(runs: { n: number }, err: () => Error): SdkBackend {
  return withSessions({
    run: (): AsyncGenerator<SdkEnvelope> => {
      runs.n += 1;
      const first = runs.n === 1;
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        if (first) throw err();
        yield { type: 'assistant', content: 'done', raw: {} };
        yield { type: 'result', sessionId: 'sess-1', content: 'done', raw: {} };
      }
      return gen();
    },
  });
}

function setup(opts: {
  err: () => Error;
  accountBlocked?: boolean;
  /** What the account probe reports for the account the turn ran on, instead of the weekly default. */
  account?: { scope: 'session' | 'week'; resetsAt?: number };
}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-limitprose-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-limitprose-f-')));
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  const logs: string[] = [];
  const runs = { n: 0 };
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: failingBackend(runs, opts.err),
    ...withAvailability(
      fakeAccountService({
        resolveCredential: async () => ({ ok: true as const, accessToken: 'tok', accountId: 'a1' }),
        // The probe's reading of the account the turn ran on; absent when it is not blocked.
        limitInfo: () =>
          opts.accountBlocked === false
            ? undefined
            : opts.account
              ? { label: 'Default', ...opts.account }
              : { label: 'Default', scope: 'week' as const, resetsAt: RESETS_AT },
        routing: () => ({
          strategy: 'round-robin' as const,
          accounts: 3,
          exhausted: 3,
          nextResetsAt: RESETS_AT,
          nextLabel: 'personal',
        }),
      }),
      { accounts: ['a1'], now: () => NOW },
    ),
    emit: (e) => events.push(e),
    logger: pino({ level: 'trace' }, { write: (s: string) => logs.push(s) }),
    now: () => NOW,
    generateChatId: () => 'chat-1',
  });
  return { daemon, events, logs, folder, metaStore, runs };
}

describe('a failure that states its reset in wording patch does not list', () => {
  it('parks on a structured resetsAt alone, off the retry ladder', async () => {
    const { daemon, events, folder, logs, runs } = setup({
      err: () => new TurnFailedError('Something unrecognised went wrong', { resetsAt: RESETS_AT }),
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    expect(lastOwed(events)?.resumeAt).toBe(RESETS_AT);
    expect(lastOwed(events)?.resetsAt).toBe(RESETS_AT);
    expect(logs.join('\n')).not.toContain('scheduling retry');
    expect(runs.n).toBe(1);
    daemon.shutdown();
  });

  it('does not read a reset out of prose: no structured limit, no park', async () => {
    const iso = new Date(RESETS_AT).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const { daemon, events, folder } = setup({
      err: () => new Error(`Claude Code process exited. It resets at ${iso}.`),
      accountBlocked: false,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    expect(lastOwed(events)?.resumeAt ?? null).not.toBe(RESETS_AT);
    daemon.shutdown();
  });

  it('is run once even with auto-resume off', async () => {
    const { daemon, folder, logs, runs } = setup({
      err: () => new TurnFailedError('Something unrecognised went wrong', { resetsAt: RESETS_AT }),
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    expect(logs.join('\n')).not.toContain('scheduling retry');
    expect(runs.n).toBe(1);
    daemon.shutdown();
  });
});

describe('the block says how the host routes', () => {
  it('carries the strategy and how many accounts are out', async () => {
    const { daemon, events, folder } = setup({
      err: () => new TurnFailedError('limit', { status: 'rejected', resetsAt: RESETS_AT }),
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    expect(lastOwed(events)?.routing).toEqual({
      strategy: 'round-robin',
      accounts: 3,
      exhausted: 3,
      nextResetsAt: RESETS_AT,
      nextLabel: 'personal',
    });
    daemon.shutdown();
  });
});

// Only a reset the provider STATED reaches the notice. With none stated, auto-resume once invented a
// minute and published it as `resetsAt` too, so the countdown promised a reset the limit never made.
describe('the reset a limit notice is allowed to state', () => {
  const stated = (facts: ConstructorParameters<typeof TurnFailedError>[1]) => (): TurnFailedError =>
    new TurnFailedError(NO_RESET_SENTENCE, facts);
  const session = (resetsAt?: number) => ({
    scope: 'session' as const,
    ...(resetsAt !== undefined ? { resetsAt } : {}),
  });

  it('states none when nothing stated one, and arms nothing either', async () => {
    const { daemon, events, folder } = setup({
      err: stated({ kind: 'rate_limit' }),
      account: session(),
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    const owed = lastOwed(events);
    expect(owed?.resumeAt).toBeUndefined();
    expect(owed?.scope).toBe('session');
    expect(owed?.resetsAt).toBeUndefined();
    daemon.shutdown();
  });

  it('does not treat the account window’s epoch-0 reset as a stated one', async () => {
    const { daemon, events, folder } = setup({
      err: stated({ kind: 'rate_limit', resetsAt: RESETS_AT }),
      account: session(0),
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    expect(lastOwed(events)?.resetsAt).toBe(RESETS_AT);
    daemon.shutdown();
  });

  it('states none when the only reset offered anywhere is epoch 0', async () => {
    const { daemon, events, folder } = setup({
      err: stated({ kind: 'rate_limit' }),
      account: session(0),
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    expect(lastOwed(events)?.resetsAt).toBeUndefined();
    daemon.shutdown();
  });
});

describe('the host’s facts for a held turn', () => {
  it('carry the account, pool and the provider’s words, and the host holds the turn', async () => {
    const message = 'Claude Code returned an error result: Session limit reached';
    const { daemon, events, folder } = setup({
      err: () => limitError(message),
      account: { scope: 'session', resetsAt: RESETS_AT },
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    expect(lastFacts(events, chatId)?.owed).toMatchObject({
      accountId: 'a1',
      scope: 'session',
      message,
    });
    expect(lastOwed(events)?.next).toBe('resume_at_reset');
    daemon.shutdown();
  });
});
