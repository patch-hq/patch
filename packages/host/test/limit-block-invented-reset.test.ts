// spec/12 § A usage or rate limit — only a reset the provider STATED reaches
// the notice.
//
// When nothing states one, auto-resume still has to pick some instant to wake
// up on, and it invents a minute. That instant was being published as the
// limit's `resetsAt` too, so the countdown promised a reset the limit had never
// mentioned — and sixty seconds later the notice degraded to "It should be back
// now" over an account that was in fact spent for days. Observed live: a chat
// parked at 19:47 on a monthly spend limit resetting Sep 15, telling the reader
// it was over at 19:48.

import { describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { TurnFailedError } from '../src/providers/claude/limits.js';
import type { LimitFacts } from '../src/providers/claude/limits.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { lastOwed } from './serverView.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const NOW = 1_700_000_000_000;
const STATED_RESET = NOW + 3 * 3_600_000;
/** A limit stated as prose only, with no reset instant anywhere in it. */
const NO_RESET_SENTENCE =
  'Claude Code returned an error result: You have hit your usage limit for this account.';

function alwaysFails(err: () => Error): SdkBackend {
  return withSessions({
    run: (): AsyncGenerator<SdkEnvelope> => {
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        throw err();
      }
      return gen();
    },
  });
}

function setup(opts: { err: () => Error; accountResetsAt?: number }) {
  const home = mkdtempSync(join(tmpdir(), 'patch-limitreset-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-limitreset-f-')));
  const events: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: alwaysFails(opts.err),
    accountService: fakeAccountService({
      resolveCredential: async () => ({ ok: true as const, accessToken: 'tok', accountId: 'a1' }),
      limitInfo: () => ({
        label: 'Default',
        scope: 'session' as const,
        ...(opts.accountResetsAt !== undefined ? { resetsAt: opts.accountResetsAt } : {}),
      }),
    }),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    now: () => NOW,
    generateChatId: () => 'chat-1',
  });
  daemon.parks.setLimitBehaviour('other_account');
  return { daemon, events, folder };
}

const stated = (facts: LimitFacts) => (): TurnFailedError =>
  new TurnFailedError(NO_RESET_SENTENCE, facts);

describe('the reset a limit notice is allowed to state', () => {
  it('states none when nothing stated one, and arms nothing either', async () => {
    const { daemon, events, folder } = setup({ err: stated({ kind: 'rate_limit' }) });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    const s = lastOwed(events);
    // The pause is real, but nothing is armed: with no stated reset the account
    // is out, and out of credit waits for the user (spec/10 § Limits) — the
    // invented minute this used to arm for is gone.
    expect(s?.resumeAt).toBeUndefined();
    expect(s?.next).toBe('ask');
    expect(s?.scope).toBe('session');
    // …but the limit itself made no promise, so the notice makes none either.
    // With no reset the surface draws no countdown at all, which is the point:
    // it can never decay into "that was N minutes ago".
    expect(s?.resetsAt).toBeUndefined();
    daemon.shutdown();
  });

  it('states the one the failure carried', async () => {
    const { daemon, events, folder } = setup({
      err: stated({ kind: 'rate_limit', resetsAt: STATED_RESET }),
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    const s = lastOwed(events);
    expect(s?.resetsAt).toBe(STATED_RESET);
    // The resume is armed for it too — a stated reset is a real wait, not a
    // fallback minute.
    expect(s?.resumeAt).toBe(STATED_RESET);
    daemon.shutdown();
  });

  it('prefers the account window’s own figure over the failure’s', async () => {
    // The window's reading beats whichever window Claude Code felt like naming.
    const accountResetsAt = NOW + 90 * 60_000;
    const { daemon, events, folder } = setup({
      err: stated({ kind: 'rate_limit', resetsAt: STATED_RESET }),
      accountResetsAt,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    expect(lastOwed(events)?.resetsAt).toBe(accountResetsAt);
    daemon.shutdown();
  });

  // Todoist: "patch error is wrong" — the banner read "That was 20690 days 23
  // hours ago", the signature of a `now - resetsAt` done against epoch 0. An
  // account probe reporting `resetsAt: 0` (an empty/zero Anthropic header —
  // see @patch/auth's claude-usage.test.ts) used to survive the `??` chain
  // here unchanged, because 0 is neither null nor undefined.
  it('does not treat the account window’s epoch-0 reset as a stated one', async () => {
    const { daemon, events, folder } = setup({
      err: stated({ kind: 'rate_limit', resetsAt: STATED_RESET }),
      accountResetsAt: 0,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    // Falls through to the failure's own stated reset instead of using 0.
    expect(lastOwed(events)?.resetsAt).toBe(STATED_RESET);
    daemon.shutdown();
  });

  it('states none when the only reset offered anywhere is epoch 0', async () => {
    const { daemon, events, folder } = setup({
      err: stated({ kind: 'rate_limit' }),
      accountResetsAt: 0,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    // Same treatment as "nothing stated one" above — never `now - 0`.
    expect(lastOwed(events)?.resetsAt).toBeUndefined();
    daemon.shutdown();
  });
});
