// An owed turn is never handed to the provider twice (plan decision 22).
//
// 20 Nov 2026: a patch_agent result arrived in a chat as a turn, the agent
// worked on it for twenty minutes, the turn hit a usage limit, and when credit
// came back the host re-sent the ORIGINAL message into the same session. The
// model said "That's the same fourth-review message again." Every path that
// sends an owed turn again now asks one question: does the session the turn
// resumes already hold it? If so it continues with a short visible message.
// If not, the original is delivered to the provider once more, and the record
// does not take it again. Either way the chat shows the original once.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend, SdkEnvelope, SdkRunOptions } from '../src/sdkBackend.js';
import { limitError } from './limitErrors.js';
import { lastFacts } from './serverView.js';
import { fakeAccountService } from '../src/testingAccountService.js';

const silent = pino({ level: 'silent' });
const NOW = Date.UTC(2023, 10, 14, 12, 0, 0);
const RESETS_AT = NOW + 3_600_000;
const SPEND_LIMIT =
  "Claude Code returned an error result: You've hit your monthly spend limit · " +
  'raise it at claude.ai/settings/usage?from=cc_cli_limit_message';
const PROMPT = 'fourth review: check the migration';
/** The one message Continue sends, on every path (spec/12 § Continue). */
const CONTINUE = 'Continue';

/** What each run does: its envelopes, then how it ends. */
type Script = { out: SdkEnvelope[]; end: 'ok' | 'limit' | 'error' | 'overload' | 'lost' | 'hang' };

function setup(scripts: Script[]) {
  const home = mkdtempSync(join(tmpdir(), 'patch-owed-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-owed-f-')));
  const runs: SdkRunOptions[] = [];
  const events: WireEvent[] = [];
  const backend: SdkBackend = {
    run: (opts): AsyncGenerator<SdkEnvelope> => {
      runs.push(opts);
      const script = scripts.shift() ?? { out: [], end: 'ok' };
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        await new Promise((r) => setTimeout(r, 2));
        for (const env of script.out) yield env;
        if (script.end === 'limit') throw limitError(SPEND_LIMIT, { resetsAt: RESETS_AT });
        if (script.end === 'error') throw new Error('socket hang up');
        if (script.end === 'overload') throw new Error('API Error: 529 (overloaded_error)');
        if (script.end === 'lost') throw new Error('No conversation found with session ID: sess-1');
        yield {
          type: 'assistant',
          content: 'done',
          sessionId: 'sess-1',
          nativeId: 'u-done',
          raw: {},
        };
        yield { type: 'result', sessionId: 'sess-1', content: 'done', raw: {} };
      }
      return gen();
    },
  };
  let clock = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: backend,
    accountService: fakeAccountService({
      resolveCredential: async () => ({ ok: true as const, accessToken: 'tok', accountId: 'a1' }),
      nextAfterExhausted: () => undefined,
    }),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => NOW + clock++,
    generateChatId: () => 'chat-1',
  });
  daemon.parks.setLimitBehaviour('other_account');
  return { daemon, runs, events, folder, home };
}

/** A first turn that ran and gave the chat its session. */
const FIRST: Script = {
  out: [{ type: 'assistant', content: 'hello', sessionId: 'sess-1', nativeId: 'u-hello', raw: {} }],
  end: 'ok',
};
/** The owed turn, cut off after the provider took it and worked on it. */
const CUT_MID_TURN: Script = {
  out: [
    { type: 'assistant', content: 'Reviewing…', sessionId: 'sess-1', nativeId: 'u-a1', raw: {} },
    {
      type: 'tool_use',
      tool: { name: 'Read', args: { path: 'm.sql' }, callId: 'c1' },
      sessionId: 'sess-1',
      nativeId: 'u-t1',
      raw: {},
    },
  ],
  end: 'limit',
};
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
/** Everything the provider was handed for this chat, in order. */
const sentToModel = (runs: SdkRunOptions[]): string[] => runs.map((r) => r.prompt);
/** The user entries the chat's record took, in order. */
const recorded = (events: WireEvent[]): string[] =>
  events.flatMap((e) => (e.type === 'chat.message' && e.role === 'user' ? [e.content] : []));

afterEach(() => {
  vi.useRealTimers();
});

async function cutTurn(scripts: Script[]) {
  const t = setup(scripts);
  const chatId = await t.daemon.spawner.spawn({ folder: t.folder });
  await t.daemon.pump.sendInput({ chatId, message: 'hi', localId: 'l1' });
  await t.daemon.pump.sendInput({ chatId, message: PROMPT, localId: 'l2' });
  return { ...t, chatId };
}

describe('an owed turn resumed after a usage limit', () => {
  it('continues with one visible message when the provider already took it', async () => {
    const { daemon, runs, events } = await cutTurn([FIRST, CUT_MID_TURN, { out: [], end: 'ok' }]);
    await settle();
    expect(daemon.parks.releaseAll()).toBe(1);
    await settle();

    const continued = CONTINUE;
    expect(sentToModel(runs)).toEqual(['hi', PROMPT, continued]);
    expect(runs[2]?.resumeSessionId).toBe('sess-1');
    // The record: the original once, then the continue message as one new entry.
    expect(recorded(events)).toEqual(['hi', PROMPT, continued]);
    const last = events.filter((e) => e.type === 'chat.message' && e.role === 'user').at(-1);
    expect(last).not.toHaveProperty('retryOfSeq');
    daemon.shutdown();
  });

  it('delivers the original once more when the provider refused it before taking it, without recording it again', async () => {
    const { daemon, runs, events } = await cutTurn([
      FIRST,
      { out: [], end: 'limit' },
      { out: [], end: 'ok' },
    ]);
    await settle();
    daemon.parks.releaseAll();
    await settle();

    expect(sentToModel(runs)).toEqual(['hi', PROMPT, PROMPT]);
    expect(recorded(events)).toEqual(['hi', PROMPT]);
    daemon.shutdown();
  });

  it('a continue that lands on a session the provider has lost says so and sends nothing more', async () => {
    const { daemon, runs, events } = await cutTurn([
      FIRST,
      CUT_MID_TURN,
      { out: [], end: 'lost' },
      { out: [], end: 'ok' },
    ]);
    await settle();
    daemon.parks.releaseAll();
    await settle(500);

    // The original prompt is not handed to a fresh session behind the user's back.
    expect(sentToModel(runs)).toEqual(['hi', PROMPT, CONTINUE]);
    expect(recorded(events)).toEqual(['hi', PROMPT, CONTINUE]);
    expect(events.some((e) => e.type === 'chat.error')).toBe(true);
    daemon.shutdown();
  });
});

describe('an owed turn retried after a transient error', () => {
  it('continues when the provider had already worked on it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { daemon, runs, events } = await cutTurn([
      FIRST,
      { out: CUT_MID_TURN.out, end: 'error' },
      { out: [], end: 'ok' },
    ]);
    await vi.advanceTimersByTimeAsync(15_000);

    const continued = CONTINUE;
    expect(sentToModel(runs)).toEqual(['hi', PROMPT, continued]);
    expect(recorded(events)).toEqual(['hi', PROMPT, continued]);
    daemon.shutdown();
  });

  it('shows every attempt as its own Continue and keeps the original once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { daemon, runs, events } = await cutTurn([
      FIRST,
      { out: CUT_MID_TURN.out, end: 'error' },
      { out: CUT_MID_TURN.out, end: 'error' },
      { out: [], end: 'ok' },
    ]);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(sentToModel(runs)).toEqual(['hi', PROMPT, CONTINUE, CONTINUE]);
    expect(recorded(events)).toEqual(['hi', PROMPT, CONTINUE, CONTINUE]);
    daemon.shutdown();
  });

  it('delivers the original once more when it failed before the provider produced anything', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { daemon, runs, events } = await cutTurn([
      FIRST,
      { out: [], end: 'error' },
      { out: [], end: 'ok' },
    ]);
    await vi.advanceTimersByTimeAsync(15_000);

    expect(sentToModel(runs)).toEqual(['hi', PROMPT, PROMPT]);
    expect(recorded(events)).toEqual(['hi', PROMPT]);
    daemon.shutdown();
  });
});

describe('Stop while a turn waits on its retry', () => {
  // The chat reads Running for the whole ladder, so Stop is on offer. It used
  // to find no turn in flight and do nothing, and the retry ran 10 s later.
  it('cancels the retry: the turn is not sent again and the chat stops reading as retrying', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { daemon, runs, events } = await cutTurn([
      FIRST,
      { out: [], end: 'error' },
      { out: [], end: 'ok' },
    ]);
    expect(lastFacts(events, 'chat-1')?.retrying).toEqual({ retryAt: expect.any(Number) });

    await daemon.stopChat('chat-1', 'user');
    await vi.advanceTimersByTimeAsync(120_000);

    expect(sentToModel(runs)).toEqual(['hi', PROMPT]);
    expect(lastFacts(events, 'chat-1')?.retrying).toBeNull();
    daemon.shutdown();
  });

  it('cancels an overload backoff the same way', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { daemon, runs, events } = await cutTurn([
      FIRST,
      { out: [], end: 'overload' },
      { out: [], end: 'ok' },
    ]);
    expect(lastFacts(events, 'chat-1')).toMatchObject({
      retrying: { retryAt: expect.any(Number) },
      owed: null,
    });

    await daemon.stopChat('chat-1', 'user');
    await vi.advanceTimersByTimeAsync(120_000);

    expect(sentToModel(runs)).toEqual(['hi', PROMPT]);
    expect(lastFacts(events, 'chat-1')?.retrying).toBeNull();
    daemon.shutdown();
  });

  it('does not come back after a host restart either', async () => {
    const { daemon, events, home } = await cutTurn([FIRST, { out: [], end: 'error' }]);
    expect(createMetaStore(home).read('chat-1')?.pendingTurn).toBeDefined();

    await daemon.stopChat('chat-1', 'user');

    expect(lastFacts(events, 'chat-1')).toMatchObject({
      retrying: null,
      failed: expect.objectContaining({ code: expect.any(String) }),
    });
    expect(createMetaStore(home).read('chat-1')?.pendingTurn).toBeUndefined();
    daemon.shutdown();
  });
});

describe('an owed turn after a host restart', () => {
  /** Two hosts on one home: the one that stopped, and the one that starts after it. */
  function hostsOn(home: string, scripts: Script[]) {
    const runs: SdkRunOptions[] = [];
    const events: WireEvent[] = [];
    const make = () => {
      let clock = 0;
      return new Daemon({
        hostId: 'd1',
        metaStore: createMetaStore(home),
        sdkBackend: {
          run: (opts): AsyncGenerator<SdkEnvelope> => {
            runs.push(opts);
            const script = scripts.shift() ?? { out: [], end: 'ok' };
            async function* gen(): AsyncGenerator<SdkEnvelope> {
              await new Promise((r) => setTimeout(r, 2));
              for (const env of script.out) yield env;
              if (script.end === 'error') throw new Error('socket hang up');
              if (script.end === 'hang') await new Promise(() => {});
              yield { type: 'result', sessionId: 'sess-1', content: 'done', raw: {} };
            }
            return gen();
          },
        },
        accountService: fakeAccountService({
          resolveCredential: async () => ({
            ok: true as const,
            accessToken: 'tok',
            accountId: 'a1',
          }),
        }),
        emit: (e) => events.push(e),
        logger: silent,
        now: () => NOW + 1_000_000 + clock++,
        generateChatId: () => 'chat-1',
      });
    };
    return { runs, events, make };
  }

  it('a turn waiting on its retry continues on the new host when the provider had worked on it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-owed-restart-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-owed-restart-f-')));
    const { runs, events, make } = hostsOn(home, [
      FIRST,
      { out: CUT_MID_TURN.out, end: 'error' },
      { out: [], end: 'ok' },
    ]);
    const first = make();
    const chatId = await first.spawner.spawn({ folder });
    await first.pump.sendInput({ chatId, message: 'hi', localId: 'l1' });
    await first.pump.sendInput({ chatId, message: PROMPT, localId: 'l2' });
    // The host stops before the 10 s retry fires.
    first.shutdown();

    const second = make();
    second.startup.hydrate();
    await settle(400);

    const continued = CONTINUE;
    expect(sentToModel(runs)).toEqual(['hi', PROMPT, continued]);
    expect(recorded(events).filter((c) => c === PROMPT)).toHaveLength(1);
    expect(recorded(events).at(-1)).toBe(continued);
    void chatId;
    second.shutdown();
  });

  it('a turn the restart cut off is not sent again: the chat is left Interrupted', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-owed-cut-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-owed-cut-f-')));
    const { runs, events, make } = hostsOn(home, [FIRST, { out: CUT_MID_TURN.out, end: 'hang' }]);
    const first = make();
    const chatId = await first.spawner.spawn({ folder });
    await first.pump.sendInput({ chatId, message: 'hi', localId: 'l1' });
    void first.pump.sendInput({ chatId, message: PROMPT, localId: 'l2' });
    await settle(100);
    first.shutdown();

    const second = make();
    second.startup.hydrate();
    await settle(300);

    expect(sentToModel(runs)).toEqual(['hi', PROMPT]);
    expect(recorded(events).filter((c) => c === PROMPT)).toHaveLength(1);
    void chatId;
    second.shutdown();
  });
});
