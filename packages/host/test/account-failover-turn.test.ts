// Failover in the REAL turn path (chatRunner), not just the rotation helper.
//
// The lived failure: a chat on an account that hit its spend limit errored,
// burned three retries and stopped — while a second, funded account sat unused.
// These assert the turn actually moves and runs again.
//
// A chat has NO account (spec/10-auth.md § Backend credentials): every turn
// asks the host for a credential and the host answers with the first stored key
// that has credit. So what a failure has to name is the key the turn RAN on,
// which arrives on the credential itself — nothing is stamped on the chat.

import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { TurnFailedError } from '../src/providers/claude/limits.js';
import type { SdkBackend, SdkEnvelope, SdkRunOptions } from '../src/sdkBackend.js';
import { limitError } from './limitErrors.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';
import { AccountChooser, AccountDirectory } from '../src/accounts/accountChoice.js';
import { createAccountService } from '../src/accounts/accountService.js';
import { credentialOutcome } from '../src/accounts/credentialOutcome.js';
import { AccountLedger } from '../src/accounts/ledger.js';
import type { ProviderAdapters } from '../src/providerAdapters.js';

const silent = pino({ level: 'silent' });
const SPEND_LIMIT =
  "Claude Code returned an error result: You've hit your monthly spend limit · " +
  'your weekly limit resets 8pm (UTC)';

/** The real account service over a ledger and chooser holding these accounts, in priority order. */
function realAccounts(ids: string[]) {
  const directory = new AccountDirectory();
  directory.register('claude', {
    held: () => ids.map((id) => ({ id, label: id, connected: true })),
    strategy: () => 'priority',
  });
  const ledger = new AccountLedger();
  const chooser = new AccountChooser(directory, ledger);
  const adapters = {
    claude: {
      accountScope: () => 'claude',
      resolveCredential: (_model: string | undefined, turn: { preferredAccountId?: string } = {}) =>
        credentialOutcome(
          chooser.choose({ scope: 'claude', pin: turn.preferredAccountId, starting: true }),
          async (a) => ({ ok: true, accessToken: 'tok', accountId: a.id }),
        ),
    },
  } as unknown as ProviderAdapters;
  const service = createAccountService({
    adapters,
    state: { directory, ledger, chooser },
    claude: { limitInfo: () => ({}) },
    codex: { limitInfo: () => undefined as undefined },
    logger: silent,
  });
  return { service, ledger };
}

/**
 * A backend whose FIRST run hits the spend limit and whose later runs succeed.
 *
 * Keyed on invocation count rather than on the account: `SdkRunOptions` carries
 * the resolved OAuth token, not the account id, so the account is not visible
 * from in here. What matters is that the failure is followed by another run at
 * all — that is the failover.
 */
function backendFailingFirst(runs: { n: number }): SdkBackend {
  return withSessions({
    run: (_opts: SdkRunOptions): AsyncGenerator<SdkEnvelope> => {
      runs.n += 1;
      const first = runs.n === 1;
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        if (first) throw limitError(SPEND_LIMIT);
        yield { type: 'assistant', content: 'done', raw: {} };
        yield { type: 'result', sessionId: 'sess-1', content: 'done', raw: {} };
      }
      return gen();
    },
  });
}

function setup(opts: {
  nextAccount?: (spent: string | undefined, msg: string) => string | undefined;
  /** Which key the host hands this turn, as the credential gate reports it. */
  runsOn?: string;
}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-failover-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-failover-folder-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  const runs = { n: 0 };
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: backendFailingFirst(runs),
    accountService: fakeAccountService({
      resolveCredential: async () => ({
        ok: true as const,
        accessToken: 'tok',
        ...(opts.runsOn !== undefined ? { accountId: opts.runsOn } : {}),
      }),
      ...(opts.nextAccount
        ? { nextAfterExhausted: (_chat, spent, msg) => opts.nextAccount!(spent, msg) }
        : {}),
    }),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, events, folder, metaStore, runs };
}

describe('a spent account moves the chat on and the turn runs again', () => {
  it('reports the key the turn RAN on, and re-runs the turn', async () => {
    const calls: { spent: string | undefined; msg: string }[] = [];
    const { daemon, folder, metaStore, runs } = setup({
      runsOn: 'a1',
      nextAccount: (spent, msg) => {
        calls.push({ spent, msg });
        return 'a2';
      },
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    // Asked, and told which key ran dry — the one the host handed this turn.
    // Anything else marks a key that is fine and leaves the spent one looking
    // healthy, which is how a host with two spent keys failed over for ever.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.spent).toBe('a1');
    expect(calls[0]?.msg).toContain('spend limit');
    // The turn ran AGAIN — the failover is not a relabelling of a dead chat.
    expect(runs.n).toBeGreaterThanOrEqual(2);
    // And nothing about an account is written to the chat, in memory or on
    // disk: the next turn asks the host again, so a key that has just reset is
    // used again with nothing having to remember to move anything back.
    expect(metaStore.read(chatId)).not.toHaveProperty('accountId');
    expect(daemon.chatState.get(chatId)).not.toHaveProperty('accountId');
  });

  it('sends again the message the agent had started, once: the cut-off attempt is cancelled and the new one completes', async () => {
    const prompts: string[] = [];
    const home = mkdtempSync(join(tmpdir(), 'patch-failover-ledger-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-failover-ledger-folder-')));
    const events: WireEvent[] = [];
    let runN = 0;
    let id = 0;
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions({
        run: (opts: SdkRunOptions): AsyncGenerator<SdkEnvelope> => {
          prompts.push(opts.prompt);
          runN += 1;
          const first = runN === 1;
          async function* gen(): AsyncGenerator<SdkEnvelope> {
            // The agent has begun the message when the account runs dry.
            yield { type: 'assistant', content: 'working', raw: {} };
            if (first) throw limitError(SPEND_LIMIT);
            yield { type: 'result', sessionId: 'sess-1', content: 'done', raw: {} };
          }
          return gen();
        },
      }),
      accountService: fakeAccountService({
        resolveCredential: async () => ({ ok: true as const, accessToken: 'tok', accountId: 'a1' }),
        nextAfterExhausted: () => 'a2',
      }),
      emit: (e) => events.push(e),
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: () => `chat-${++id}`,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(prompts.length).toBeGreaterThanOrEqual(2), { timeout: 10_000 });
    await vi.waitFor(() => expect(daemon.chatState.get(chatId)?.activity).toBe('idle'), {
      timeout: 10_000,
    });

    // The message was begun on the first account and is sent again once, on the next.
    expect(prompts).toEqual(['go', 'go']);
    const ledger = JSON.parse(
      readFileSync(join(home, 'chats', chatId, 'session.json'), 'utf8'),
    ) as { entries: Array<{ localId: string; content: string; state: string }> };
    const forGo = ledger.entries.filter((e) => e.content === 'go');
    expect(forGo.map((e) => e.state)).toEqual(['cancelled', 'completed']);
    // The person sees one message, not a repeat of it.
    const userBubbles = events.filter(
      (e) => e.type === 'chat.message' && (e as { role?: string }).role === 'user',
    );
    expect(userBubbles).toHaveLength(1);
  });

  it('does NOT mark the chat errored — the turn is being retried, not lost', async () => {
    const { daemon, folder } = setup({ nextAccount: () => 'a2' });
    const chatId = await daemon.spawner.spawn({ folder, accountId: 'a1' });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    expect(daemon.chatState.get(chatId)?.status).not.toBe('errored');
  });

  it('leaves the chat alone when no account has any credit', async () => {
    // Nothing to switch to: it must fall through to the ordinary wait, not
    // silently re-run on the same spent account forever.
    const { daemon, folder, runs } = setup({ runsOn: 'a1', nextAccount: () => undefined });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    expect(runs.n).toBe(1);
    expect(daemon.chatState.get(chatId)?.activity).not.toBe('running');
  });

  it('gives up after ONE go on each account — it does not fail over in a loop', async () => {
    // Both accounts are spent. Every refusal is recorded, so the chooser never
    // hands a spent account out again and the turn waits for the reset.
    const home = mkdtempSync(join(tmpdir(), 'patch-failover-loop-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-failover-loopf-')));
    const runs = { n: 0 };
    const accounts = realAccounts(['a1', 'a2']);
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions({
        run: (): AsyncGenerator<SdkEnvelope> => {
          runs.n += 1;
          async function* gen(): AsyncGenerator<SdkEnvelope> {
            throw limitError(SPEND_LIMIT);
            yield { type: 'result', raw: {} };
          }
          return gen();
        },
      }),
      accountService: accounts.service,
      emit: () => undefined,
      logger: silent,
      now: () => Date.now(),
      generateChatId: () => 'chat-loop',
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    let last = -1;
    for (let i = 0; i < 20 && last !== runs.n; i++) {
      last = runs.n;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(runs.n).toBe(2);
    expect(accounts.ledger.get('a1')).toBeDefined();
    expect(accounts.ledger.get('a2')).toBeDefined();
    expect(daemon.chatState.get(chatId)?.activity).not.toBe('running');
  });

  it("hands the host the limit's OWN reset instant, not just the sentence", async () => {
    // The reset the host records is what arms the retry for the whole host.
    // Claude Code states it twice — as an exact epoch in `quotaLimits.resetsAt`
    // and, sometimes, as prose ("resets 8pm (UTC)") — and the host was reading
    // only the prose. A refusal that carries the structured field and no
    // sentence therefore sidelined the account with NO reset time at all, so
    // nothing was armed for its return and it stayed sidelined until someone
    // touched a credential.
    const RESETS_AT = 1_700_000_000_000 + 3 * 3_600_000;
    const home = mkdtempSync(join(tmpdir(), 'patch-failover-limit-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-failover-limitf-')));
    const seen: ({ resetsAt?: number } | undefined)[] = [];
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions({
        run: (): AsyncGenerator<SdkEnvelope> => {
          async function* gen(): AsyncGenerator<SdkEnvelope> {
            throw new TurnFailedError(
              'Claude Code returned an error result: 5-hour limit reached',
              {
                kind: 'rate_limit',
                status: 'rejected',
                resetsAt: RESETS_AT,
              },
            );
            yield { type: 'result', raw: {} };
          }
          return gen();
        },
      }),
      accountService: fakeAccountService({
        resolveCredential: async () => ({ ok: true as const, accessToken: 'tok', accountId: 'a1' }),
        nextAfterExhausted: (_chatId, _spent, _msg, limit) => {
          seen.push(limit);
          return undefined;
        },
      }),
      emit: () => undefined,
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: () => 'chat-limit',
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.resetsAt).toBe(RESETS_AT);
    daemon.shutdown();
  });

  it('is not consulted for a failure that is not about credit', async () => {
    // A 529 clears on the account you are already on; switching would be churn.
    let asked = 0;
    const home = mkdtempSync(join(tmpdir(), 'patch-failover-x-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-failover-xf-')));
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions({
        run: (): AsyncGenerator<SdkEnvelope> => {
          async function* gen(): AsyncGenerator<SdkEnvelope> {
            throw new Error('API Error: 529 overloaded_error');
            yield { type: 'result', raw: {} };
          }
          return gen();
        },
      }),
      accountService: fakeAccountService({
        nextAfterExhausted: () => {
          asked += 1;
          return 'a2';
        },
      }),
      emit: () => undefined,
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: () => 'chat-x',
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    expect(asked).toBe(0);
  });
});

describe('which account a turn ran on is said (spec/10 § Backend credentials)', () => {
  function switching(opts: { spent: boolean; until?: number; bothSpent?: boolean }) {
    const home = mkdtempSync(join(tmpdir(), 'patch-switch-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-switch-folder-')));
    const events: WireEvent[] = [];
    const runs = { n: 0 };
    const turns: Array<{ chatId: string; preferredAccountId?: string } | undefined> = [];
    let resolved = 0;
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: backendFailingFirst(runs),
      // The first turn runs on a1; the re-run, a1 being spent, on a2.
      accountService: fakeAccountService({
        resolveCredential: async (_model, turn) => {
          turns.push(turn);
          resolved += 1;
          return { ok: true as const, accessToken: 'tok', accountId: resolved === 1 ? 'a1' : 'a2' };
        },
        label: (id) => ({ a1: 'work', a2: 'personal' })[id],
        spent: (id) =>
          opts.bothSpent
            ? { spent: true, until: 1_700_000_500_000 }
            : id === 'a1' && opts.spent
              ? { spent: true, ...(opts.until ? { until: opts.until } : {}) }
              : { spent: false },
        nextAfterExhausted: () => 'a2',
      }),

      emit: (e) => events.push(e),
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: () => 'chat-1',
    });
    return { daemon, events, folder, turns };
  }

  it('a turn that moved because the last account ran out says so, once, with when it comes back', async () => {
    const { daemon, events, folder } = switching({ spent: true, until: 1_700_000_500_000 });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    await vi.waitFor(() =>
      expect(events.some((e) => e.type === 'chat.message' && e.accountSwitch !== undefined)).toBe(
        true,
      ),
    );
    const lines = events.filter(
      (e): e is Extract<WireEvent, { type: 'chat.message' }> =>
        e.type === 'chat.message' && e.accountSwitch !== undefined,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      role: 'system',
      content: 'Switched from work to personal — work is out of credit',
      accountSwitch: { from: 'work', to: 'personal', until: 1_700_000_500_000 },
      line: { type: 'account_switch', from: 'work', to: 'personal', until: 1_700_000_500_000 },
    });
  });

  it('a move onto an account that is itself spent is not announced as a switch', async () => {
    const { daemon, events, folder } = switching({ spent: true, bothSpent: true });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    await vi.waitFor(() =>
      expect(events.some((e) => e.type === 'chat.idle' || e.type === 'chat.state')).toBe(true),
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(events.some((e) => e.type === 'chat.message' && e.accountSwitch !== undefined)).toBe(
      false,
    );
  });

  it('a move that is the strategy working, not a spent account, says nothing', async () => {
    const { daemon, events, folder } = switching({ spent: false });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    await vi.waitFor(() =>
      expect(events.some((e) => e.type === 'chat.state' && e.account?.id === 'a2')).toBe(true),
    );
    expect(events.some((e) => e.type === 'chat.message' && e.accountSwitch !== undefined)).toBe(
      false,
    );
  });

  it('the chat’s state names the account its latest turn ran on', async () => {
    const { daemon, events, folder } = switching({ spent: true });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    await vi.waitFor(() =>
      expect(events.filter((e) => e.type === 'chat.state').at(-1)).toMatchObject({
        account: { id: 'a2', label: 'personal' },
      }),
    );
  });

  it('asks for the credential with the chat and its preferred account', async () => {
    const { daemon, folder, turns } = switching({ spent: false });
    const chatId = await daemon.spawner.spawn({ folder, preferredAccountId: 'a2' });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    expect(turns[0]).toEqual({ chatId, preferredAccountId: 'a2' });
  });
});

describe('an account switch resumes the same session (spec/10 § Limits)', () => {
  it('re-runs the turn on the new account resuming the same session, and does not replay the message', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-failover-carry-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-failover-carryf-')));
    const events: WireEvent[] = [];
    const seen: SdkRunOptions[] = [];
    let account = 'a1';
    let failNext = false;
    let id = 0;
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions({
        run: (opts: SdkRunOptions): AsyncGenerator<SdkEnvelope> => {
          seen.push(opts);
          const fail = failNext;
          failNext = false;
          async function* gen(): AsyncGenerator<SdkEnvelope> {
            if (fail) {
              account = 'a2';
              throw limitError(SPEND_LIMIT);
            }
            yield {
              type: 'assistant',
              content: 'reply',
              raw: { type: 'assistant', message: { usage: { input_tokens: 5 } } },
            };
            yield { type: 'result', sessionId: 'sess-a', content: 'reply', raw: {} };
          }
          return gen();
        },
      }),
      accountService: fakeAccountService({
        resolveCredential: async () => ({
          ok: true as const,
          accessToken: 'tok',
          accountId: account,
        }),
        nextAfterExhausted: () => 'a2',
      }),
      emit: (e) => events.push(e),
      logger: silent,
      now: () => Date.now(),
      generateChatId: () => `chat-${++id}`,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'first question', localId: 'l1' });
    await vi.waitFor(() =>
      expect(events.some((e) => e.type === 'chat.message' && e.role === 'assistant')).toBe(true),
    );
    failNext = true;
    await daemon.pump.sendInput({ chatId, message: 'second question', localId: 'l2' });
    await vi.waitFor(() => expect(seen.length).toBeGreaterThanOrEqual(3));
    await vi.waitFor(() => expect(seen.length).toBeGreaterThanOrEqual(3));
    const rerun = seen[2]!;
    // Nothing is rebuilt: the provider's own resume carries the session across.
    expect(rerun.resumeSessionId).toBe('sess-a');
    expect(rerun.accountId).toBe('a2');
    // The message is folded into its original bubble, not drawn a second time.
    const userMsgs = events.filter(
      (e) => e.type === 'chat.message' && e.role === 'user' && e.content === 'second question',
    );
    expect(userMsgs.length).toBeGreaterThan(0);
    expect(
      userMsgs.slice(1).every((e) => e.type === 'chat.message' && e.retryOfSeq !== undefined),
    ).toBe(true);
  });
});

describe('a failure that is not about credit does not spend an account', () => {
  it('an account nearly spent but not refused is not marked spent by an unrelated crash', async () => {
    // The lived failure (1 Nov 2026): the host restarted mid-turn, the turn died
    // with "Cannot write to terminated process" — no limit stated — and the
    // account it ran on was at 99% of its week. The 98% forecast was read as
    // proof the crash was about credit, the account was marked spent with that
    // sentence as the reason, and every chat then reported "every account on
    // this host is out of credit" while the accounts were still answering.
    const home = mkdtempSync(join(tmpdir(), 'patch-failover-forecast-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-failover-forecastf-')));
    const NOW = 1_700_000_000_000;
    const asked: string[] = [];
    let id = 0;
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions({
        run: (): AsyncGenerator<SdkEnvelope> => {
          async function* gen(): AsyncGenerator<SdkEnvelope> {
            throw new Error('Cannot write to terminated process');
            yield { type: 'result', raw: {} };
          }
          return gen();
        },
      }),
      accountService: fakeAccountService({
        resolveCredential: async () => ({ ok: true as const, accessToken: 'tok', accountId: 'a1' }),
        // 99% of the week used, not refused: no pool is named as out.
        limitInfo: () => ({ utilization: 0.99, resetsAt: NOW + 3_600_000 }),
        nextAfterExhausted: (_chatId, spent) => {
          asked.push(spent ?? '?');
          return undefined;
        },
      }),

      emit: () => undefined,
      logger: silent,
      now: () => NOW,
      generateChatId: () => `chat-${++id}`,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    await new Promise((r) => setTimeout(r, 100));
    expect(asked).toEqual([]);
  });

  it('an account the provider REFUSED is still marked spent when the turn dies of something unstated', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-failover-refused-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-failover-refusedf-')));
    const NOW = 1_700_000_000_000;
    const asked: string[] = [];
    let id = 0;
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions({
        run: (): AsyncGenerator<SdkEnvelope> => {
          async function* gen(): AsyncGenerator<SdkEnvelope> {
            throw new Error('Claude Code process exited with code 143');
            yield { type: 'result', raw: {} };
          }
          return gen();
        },
      }),
      accountService: fakeAccountService({
        resolveCredential: async () => ({ ok: true as const, accessToken: 'tok', accountId: 'a1' }),
        limitInfo: () => ({ scope: 'week' as const, resetsAt: NOW + 3_600_000 }),
        nextAfterExhausted: (_chatId, spent) => {
          asked.push(spent ?? '?');
          return undefined;
        },
      }),

      emit: () => undefined,
      logger: silent,
      now: () => NOW,
      generateChatId: () => `chat-${++id}`,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'go' });
    await vi.waitFor(() => expect(asked).toEqual(['a1']));
  });
});
