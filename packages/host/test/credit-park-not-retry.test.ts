// A turn blocked on credit WAITS, and is still there when credit comes back.
//
// The lived failure, 6 Oct 2026, chat 01M3Y2GYHVQB6N1N3MV6WH6P32 ("Cadence
// Automation Integration Setup") on the Mac. Both of the host's Claude accounts
// hit their spend limit at 19:00. Claude Code said so, and said when it lifted:
//
//   You've hit your monthly spend limit · raise it at
//   claude.ai/settings/usage?from=cc_cli_limit_message · your weekly limit
//   resets 9pm (Europe/London)
//
// Nothing could read `(Europe/London)` — only `(UTC)` was parsed — so the
// account was sidelined with no reset instant, the credit retry armed nothing,
// and the turn fell through to a 60-SECOND GUESS. That guess re-ran a real turn
// against a host the host had just reported as having no credit anywhere,
// once a minute, 48 times. The 49th died with `Claude Code process exited with
// code 143` instead of a limit message, which put it on the generic retry
// ladder, which spent four attempts and left the chat errored reading that —
// with no trace that it had ever been about credit. The limit reset at 21:00
// and nothing resumed. It sat dead for thirteen hours.
//
// So: four behaviours, each of which on its own would have ended the loop.

import { refused } from './support/refused.js';
import { describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { limitError } from './limitErrors.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { lastOwed } from './serverView.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });
const NOW = Date.UTC(2023, 10, 14, 12, 0, 0);

/** The refusal as the Mac logged it, with the reset the provider states as a field. */
const STATED_SPEND_LIMIT =
  "Claude Code returned an error result: You've hit your monthly spend limit · " +
  'raise it at claude.ai/settings/usage?from=cc_cli_limit_message · ' +
  'your weekly limit resets 9pm (Europe/London)';
const STATED_RESET = Date.UTC(2023, 10, 14, 21, 0, 0);

/** The same refusal with no reset stated at all — nothing to arm a timer for. */
const NO_RESET_SPEND_LIMIT =
  "Claude Code returned an error result: You've hit your monthly spend limit · " +
  'raise it at claude.ai/settings/usage?from=cc_cli_limit_message';

/** What the 49th re-run actually died of: a killed `claude`, saying nothing. */
const PROCESS_KILLED = 'Claude Code process exited with code 143';

function alwaysFailing(message: string, runs: { n: number }, resetsAt?: number): SdkBackend {
  return withSessions({
    run: (): AsyncGenerator<SdkEnvelope> => {
      runs.n += 1;
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        throw message === PROCESS_KILLED
          ? refused(message)
          : limitError(message, resetsAt !== undefined ? { resetsAt } : {});
        yield { type: 'result', raw: {} };
      }
      return gen();
    },
  });
}

function setup(opts: {
  failWith: string;
  resetsAt?: number;
  hostOutOfCredit?: boolean;
  autoResume?: boolean;
}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-credit-park-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-credit-park-f-')));
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  const runs = { n: 0 };
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: alwaysFailing(opts.failWith, runs, opts.resetsAt),
    accountService: fakeAccountService({
      resolveCredential: async () => ({ ok: true as const, accessToken: 'tok', accountId: 'a1' }),
      nextAfterExhausted: () => undefined,
      ...(opts.hostOutOfCredit !== undefined
        ? { hostOutOfCredit: () => opts.hostOutOfCredit! }
        : {}),
    }),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => NOW,
    generateChatId: () => 'chat-credit',
    // Nowhere to fail over to: every key on this host is spent. This is the
    // answer the account chooser gave 48 times.
  });
  // On, as it is on the hosts this happened to — it is what the Mac's
  // "scheduling auto-resume" line comes from. The runner defaults it off, so a
  // test that left it off would exercise the no-park path instead and prove
  // nothing about the loop.
  return { daemon, events, folder, metaStore, runs };
}

describe('out of credit with NO stated reset: park, do not guess a minute', () => {
  it('arms no resume at all rather than re-running in 60 seconds', async () => {
    const { daemon, events, folder, runs } = setup({ failWith: NO_RESET_SPEND_LIMIT });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });

    // ONE run. Before the fix a timer was armed for NOW + 60s, and the whole
    // cycle began again — each go a fresh `claude` process against a host with
    // no credit, none of which could ever succeed.
    expect(runs.n).toBe(1);
    // And nothing claims a resume time. `resumeAt` is what draws
    // "paused — resuming at HH:MM": the 60-second fallback published itself
    // here, so every unstated limit promised to lift in a minute.
    expect(lastOwed(events)?.resumeAt).toBeUndefined();
    daemon.shutdown();
  });

  it('still OWES the turn — parked, and released by the first sight of credit', async () => {
    const { daemon, folder, metaStore, runs } = setup({ failWith: NO_RESET_SPEND_LIMIT });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });

    // Not retrying must not mean dropping it. The turn is on disk...
    expect(metaStore.read(chatId)?.pendingTurn?.message).toBe('go');
    expect(daemon.parks.waitingOnCredit(chatId)).toBe(true);
    // ...and credit being seen sends it on by itself: nothing is pressed.
    expect(daemon.parks.creditSeen()).toBe(1);
    await new Promise((r) => setTimeout(r, 100));
    expect(runs.n).toBe(2);
    daemon.shutdown();
  });

  it('is a wait, not a failure: nothing recorded as an error, the chat is not errored', async () => {
    const { daemon, folder, metaStore } = setup({ failWith: NO_RESET_SPEND_LIMIT });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });

    expect(metaStore.read(chatId)?.lastError).toBeUndefined();
    expect(daemon.chatState.get(chatId)?.activity).toBe('idle');
    expect(daemon.chatState.get(chatId)?.status).not.toBe('errored');
    daemon.shutdown();
  });
});

describe('a reset the provider states is the wait', () => {
  it('schedules the resume for the stated reset, not for a minute away', async () => {
    const { daemon, events, folder, runs } = setup({
      failWith: STATED_SPEND_LIMIT,
      resetsAt: STATED_RESET,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });

    expect(runs.n).toBe(1);
    const resumingAt = lastOwed(events)?.resumeAt;
    expect(resumingAt).toBe(Date.UTC(2023, 10, 14, 21, 0, 0));
    expect(resumingAt).toBeGreaterThan(NOW + 60_000);
    daemon.shutdown();
  });
});

describe('a failure that says nothing, on a host with no credit, is still a credit block', () => {
  it('is run once and parked', async () => {
    const { daemon, folder, runs } = setup({
      failWith: PROCESS_KILLED,
      hostOutOfCredit: true,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });

    expect(runs.n).toBe(1);
    daemon.shutdown();
  });

  it('is a wait too: no error recorded, and the turn is parked for the resume to find', async () => {
    const { daemon, events, folder, metaStore } = setup({
      failWith: PROCESS_KILLED,
      hostOutOfCredit: true,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });

    expect(metaStore.read(chatId)?.lastError).toBeUndefined();
    expect(events.filter((e) => e.type === 'chat.error')).toHaveLength(0);
    expect(metaStore.read(chatId)?.pendingTurn?.message).toBe('go');
    daemon.shutdown();
  });
});

describe('credit stays with the provider that owns it', () => {
  it('does not turn a Codex process failure into a Claude usage limit', async () => {
    const { daemon, folder, metaStore, events } = setup({
      failWith: PROCESS_KILLED,
      hostOutOfCredit: true,
    });
    const chatId = await daemon.spawner.spawn({ folder, model: 'openai/gpt-5.6-sol' });
    await daemon.pump.sendInput({ chatId, message: 'go' });

    expect(metaStore.read(chatId)?.lastError?.outOfCredit).not.toBe(true);
    expect(metaStore.read(chatId)?.lastError?.message).toContain(PROCESS_KILLED);
    expect(lastOwed(events)).toBeNull();
    daemon.shutdown();
  });
});

describe('out of credit is a wait, never an error row', () => {
  it('posts no chat.error when no reset is stated', async () => {
    const { daemon, events, folder } = setup({ failWith: NO_RESET_SPEND_LIMIT });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });

    expect(events.filter((e) => e.type === 'chat.error')).toHaveLength(0);
    daemon.shutdown();
  });

  it('posts none when the reset is hours away either', async () => {
    const { daemon, events, folder } = setup({
      failWith: STATED_SPEND_LIMIT,
      resetsAt: STATED_RESET,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });

    expect(events.filter((e) => e.type === 'chat.error')).toHaveLength(0);
    daemon.shutdown();
  });
});
