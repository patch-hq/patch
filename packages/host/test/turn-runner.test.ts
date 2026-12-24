// The turn runner (spec/12 § Retry and limits): one runner per chat and track starts every turn, asking Q1 (can this
// model run now?), Q2 (what is sent?) and Q3 (what came back?). These run it over the real availability owners.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatBranchesEvent, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createClaudeSessionProbe } from '../src/history.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { TurnFailedError } from '../src/providers/claude/limits.js';
import type { CredentialResult } from '../src/providerAdapters.js';
import { CredentialUnanswered } from '../src/credentialBroker.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import {
  fakeAccountService,
  testAccountState,
  withAvailability,
} from '../src/testingAccountService.js';
import { limitError } from './limitErrors.js';
import { readBack } from './helpers/readBack.js';
import { sideAt } from './forkPointFromLog.js';
import { lastFacts, lastOwed } from './serverView.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });
const NOW = 1_700_000_000_000;
const MODEL_A = 'claude-fable-5-2';
const MODEL_B = 'claude-opus-4-8';
const NEEDS_CREDITS = 'Fable 5.2 requires usage credits';

type Step = Error | 'ok';

/** A host whose provider does what the script says, run by run, over one home that survives a restart. */
function world(
  opts: {
    accounts?: string[];
    reachable?: () => Promise<boolean>;
    darkWake?: { isFullyAwake(): Promise<boolean> };
  } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'patch-runner-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-runner-f-')));
  mkdirSync(folder, { recursive: true });
  const clock = { now: NOW };
  const state = testAccountState(opts.accounts ?? ['a1'], { now: () => clock.now });
  const script: Step[] = [];
  /** What the server says to each credential ask, in order; it hands over once the script is spent. */
  const credentials: CredentialResult[] = [];
  const runs: { prompt: string; model: string | undefined }[] = [];
  const backend: SdkBackend = withSessions({
    run: (o): AsyncGenerator<SdkEnvelope> => {
      runs.push({ prompt: String(o.prompt), model: o.model });
      const step = script.shift() ?? 'ok';
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        if (step !== 'ok') throw step;
        yield { type: 'assistant', content: 'done', raw: {} };
        yield { type: 'result', sessionId: 'sess-1', content: 'done', raw: {} };
      }
      return gen();
    },
  });
  const hosts: Daemon[] = [];
  const start = (events: WireEvent[] = []) => {
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: backend,
      ...withAvailability(
        fakeAccountService({
          resolveCredential: async (_m, turn) =>
            credentials.shift() ?? {
              ok: true as const,
              accessToken: 'tok',
              accountId: turn?.chosenAccountId,
            },
          label: (id) => id,
        }),
        {
          state,
          now: () => clock.now,
          ...(opts.reachable ? { reachable: opts.reachable } : {}),
          ...(opts.darkWake ? { darkWake: opts.darkWake } : {}),
        },
      ),
      emit: (e) => events.push(e),
      logger: silent,
      now: () => clock.now,
      generateChatId: () => 'chat-1',
    });
    hosts.push(daemon);
    return { daemon, ledger: state.ledger, events };
  };
  return { folder, script, credentials, runs, clock, start };
}
type World = ReturnType<typeof world>;

afterEach(() => vi.useRealTimers());

const waits = (d: Daemon, chatId: string) => d.sessionTurns.waitOf(chatId)?.reason.kind;
const errors = (events: WireEvent[]) => events.filter((e) => e.type === 'chat.error');
const settle = (ms = 100) => new Promise((r) => setTimeout(r, ms));

async function chatOn(w: World, model = MODEL_A) {
  const t = w.start();
  const chatId = await t.daemon.spawner.spawn({ folder: w.folder, model });
  return { ...t, chatId };
}

describe('a turn refused for want of credit', () => {
  it('waits with the real reason, however soon a probe reads the account as fine, and is never stuck running', async () => {
    const w = world();
    const { daemon, ledger, events, chatId } = await chatOn(w);
    w.script.push(limitError(NEEDS_CREDITS, { resetsAt: NOW + 3_600_000 }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(waits(daemon, chatId)).toBe('limit'));

    // The probe measures the session and week windows only, both healthy, 650ms after the refusal.
    w.clock.now += 650;
    ledger.creditSeen('a1', w.clock.now, ['session', 'week', 'unscoped']);
    await settle();

    expect(waits(daemon, chatId)).toBe('limit');
    expect(w.runs).toHaveLength(1);
    expect(daemon.chatState.get(chatId)?.activity).toBe('idle');
    expect(daemon.sessionTurns.isWorking(chatId)).toBe(false);
    expect(errors(events)).toEqual([]);
    expect(lastOwed(events)?.message).toContain('requires usage credits');

    // Pressing resume is one real attempt, which now goes through.
    expect(daemon.sessionTurns.resumeNow(chatId)).toBe(true);
    await vi.waitFor(() => expect(w.runs).toHaveLength(2));
    await vi.waitFor(() => expect(daemon.sessionTurns.owes(chatId)).toBe(false));
    expect(daemon.sessionTurns.waitOf(chatId)).toBeUndefined();
  });

  it('goes on by itself when the stated reset passes, without a sweep', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const w = world();
    const { daemon, chatId } = await chatOn(w);
    w.script.push(limitError(NEEDS_CREDITS, { resetsAt: NOW + 3_600_000 }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.advanceTimersByTimeAsync(10);
    expect(waits(daemon, chatId)).toBe('limit');
    w.clock.now = NOW + 3_600_001;
    await vi.advanceTimersByTimeAsync(3_600_100);
    await vi.waitFor(() => expect(w.runs).toHaveLength(2));
  });

  it('a model switch while it waits runs the turn on the new model at once', async () => {
    const w = world();
    const { daemon, events, chatId } = await chatOn(w);
    w.script.push(limitError(NEEDS_CREDITS, { resetsAt: NOW + 3_600_000 }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(waits(daemon, chatId)).toBe('limit'));

    await daemon.settings.setModel(chatId, MODEL_B, { retry: true });
    await vi.waitFor(() => expect(w.runs).toHaveLength(2));
    expect(w.runs[1]).toMatchObject({ prompt: 'go' });
    expect(daemon.chatState.get(chatId)?.model).toBe(MODEL_B);
    expect(errors(events)).toEqual([]);
  });

  it('a message sent to a waiting chat is queued behind the waiting turn, and both run in order', async () => {
    const w = world();
    const { daemon, chatId } = await chatOn(w);
    w.script.push(limitError(NEEDS_CREDITS, { resetsAt: NOW + 3_600_000 }));
    await daemon.intake.sendInput({ chatId, message: 'one', localId: 'L1' });
    await vi.waitFor(() => expect(waits(daemon, chatId)).toBe('limit'));
    await daemon.intake.sendInput({ chatId, message: 'two', localId: 'L2' });
    expect(w.runs).toHaveLength(1);
    daemon.sessionTurns.resumeNow(chatId);
    await vi.waitFor(() => expect(w.runs).toHaveLength(3));
    expect(w.runs.map((r) => r.prompt).slice(0, 2)).toEqual(['one', 'one']);
    expect(w.runs[2]!.prompt).toContain('two');
  });
});

describe('a turn whose credential was refused', () => {
  it('waits signed out, tells Settings, and carries on once the account is signed in again', async () => {
    const w = world();
    const { daemon, ledger, events, chatId } = await chatOn(w);
    w.script.push(new Error('API Error: 401 authentication_error: invalid bearer token'));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(waits(daemon, chatId)).toBe('signedOut'));
    expect(events.some((e) => e.type === 'host.unauthenticated')).toBe(true);
    expect(errors(events)).toEqual([]);
    await vi.waitFor(() => expect(daemon.chatState.get(chatId)?.activity).toBe('idle'));
    expect(daemon.sessionTurns.owes(chatId)).toBe(true);
    expect(w.runs).toHaveLength(1);

    // A new credential for the account clears what was learned about the old one.
    ledger.clear('a1');
    await vi.waitFor(() => expect(w.runs).toHaveLength(2));
    await vi.waitFor(() => expect(daemon.sessionTurns.owes(chatId)).toBe(false));
    expect(w.runs[1]!.prompt).toBe('go');
  });

  it('moves to another account that is signed in, without waiting', async () => {
    const w = world({ accounts: ['a1', 'a2'] });
    const { daemon, events, chatId } = await chatOn(w);
    w.script.push(new Error('API Error: 401 authentication_error: invalid bearer token'));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(w.runs).toHaveLength(2));
    await vi.waitFor(() => expect(daemon.sessionTurns.owes(chatId)).toBe(false));
    expect(events.some((e) => e.type === 'host.unauthenticated')).toBe(true);
    expect(errors(events)).toEqual([]);
  });
});

const SILENT: CredentialResult = {
  ok: false,
  reason: 'Work: The server did not hand over the credential in time',
  unanswered: true,
};
const answered = (d: Daemon) =>
  d.availability.reachability.noteAnswer(d.availability.reachability.server);
const signedOutEvents = (events: WireEvent[]) =>
  events.filter((e) => e.type === 'host.unauthenticated');

describe('a turn whose credential the server has not handed over', () => {
  it('waits for the server, says nothing is signed out, and runs once when the server answers', async () => {
    const w = world();
    const { daemon, events, chatId } = await chatOn(w);
    w.credentials.push(SILENT);
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(waits(daemon, chatId)).toBe('outage'));
    expect(signedOutEvents(events)).toEqual([]);
    expect(errors(events)).toEqual([]);
    expect(w.runs).toHaveLength(0);
    expect(daemon.chatState.get(chatId)?.activity).toBe('idle');
    expect(daemon.sessionTurns.owes(chatId)).toBe(true);
    expect(lastFacts(events, chatId)?.retrying).toMatchObject({
      cause: 'outage',
      unreachable: true,
      provider: 'the Patch server',
    });

    answered(daemon);
    await vi.waitFor(() => expect(w.runs).toHaveLength(1));
    await vi.waitFor(() => expect(daemon.sessionTurns.owes(chatId)).toBe(false));
    await settle();
    expect(w.runs).toHaveLength(1);
    expect(signedOutEvents(events)).toEqual([]);
  });

  it('tries again by itself when the backoff passes', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const w = world();
    const { daemon, chatId } = await chatOn(w);
    w.credentials.push(SILENT);
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.advanceTimersByTimeAsync(10);
    expect(waits(daemon, chatId)).toBe('outage');
    await vi.advanceTimersByTimeAsync(5_100);
    await vi.waitFor(() => expect(w.runs).toHaveLength(1));
  });

  it('a real refusal after the wait is a sign-in problem, exactly as before', async () => {
    const w = world();
    const { daemon, events, chatId } = await chatOn(w);
    w.credentials.push(SILENT, { ok: false, reason: 'Work: no such credential' });
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(waits(daemon, chatId)).toBe('outage'));
    answered(daemon);
    await vi.waitFor(() => expect(errors(events)).toHaveLength(1));
    expect(errors(events)[0]).toMatchObject({ error: { code: 'claude_oauth_missing' } });
    expect(signedOutEvents(events)).toHaveLength(1);
    expect(w.runs).toHaveLength(0);
  });

  it('Stop while it waits ends the turn, and the server answering later runs nothing', async () => {
    const w = world();
    const { daemon, events, chatId } = await chatOn(w);
    w.credentials.push(SILENT);
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(waits(daemon, chatId)).toBe('outage'));
    await daemon.stopChat(chatId, 'user');
    expect(daemon.sessionTurns.owes(chatId)).toBe(false);
    expect(daemon.sessionTurns.waitOf(chatId)).toBeUndefined();
    answered(daemon);
    await settle();
    expect(w.runs).toHaveLength(0);
    expect(errors(events)).toEqual([]);
  });

  it('a host restart finds the turn owed, and it runs once the server answers', async () => {
    const w = world();
    const first = await chatOn(w);
    w.credentials.push(SILENT);
    await first.daemon.intake.sendInput({ chatId: first.chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(waits(first.daemon, first.chatId)).toBe('outage'));
    first.daemon.shutdown();

    w.credentials.push(SILENT);
    const next = w.start();
    next.daemon.startup.hydrate();
    await vi.waitFor(() => expect(waits(next.daemon, first.chatId)).toBe('outage'));
    expect(w.runs).toHaveLength(0);
    expect(signedOutEvents(next.events)).toEqual([]);

    answered(next.daemon);
    await vi.waitFor(() => expect(w.runs).toHaveLength(1));
  });

  /** A host whose look at the server hangs until `open()`: the failure is being judged while the person acts. */
  function judging() {
    let open!: () => void;
    const gate = new Promise<boolean>((resolve) => (open = () => resolve(true)));
    return { reachable: () => gate, open };
  }

  it('Stop while the failed start is being judged still ends the turn: nothing runs', async () => {
    const hang = judging();
    const w = world({ reachable: hang.reachable });
    const { daemon, events, chatId } = await chatOn(w);
    w.credentials.push(SILENT);
    void daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await settle(50);
    const stopped = daemon.stopChat(chatId, 'user');
    hang.open();
    await stopped;
    await settle(300);
    expect(w.runs).toHaveLength(0);
    expect(daemon.sessionTurns.owes(chatId)).toBe(false);
    answered(daemon);
    await settle(200);
    expect(w.runs).toHaveLength(0);
    expect(errors(events)).toEqual([]);
  });

  it('withdrawing the message while the failed start is being judged runs nothing', async () => {
    const hang = judging();
    const w = world({ reachable: hang.reachable });
    const { daemon, chatId } = await chatOn(w);
    w.credentials.push(SILENT);
    void daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await settle(50);
    await daemon.sessionTurns.unqueue(chatId, 'L1', undefined);
    hang.open();
    await settle(300);
    answered(daemon);
    await settle(200);
    expect(w.runs).toHaveLength(0);
    expect(daemon.sessionTurns.owes(chatId)).toBe(false);
  });

  it('a chat whose process is already live takes its next turn at once while the server is silent', async () => {
    const w = world();
    const { daemon, chatId } = await chatOn(w);
    await daemon.intake.sendInput({ chatId, message: 'one', localId: 'L1' });
    await vi.waitFor(() => expect(w.runs).toHaveLength(1));
    const { reachability } = daemon.availability;
    await reachability.noteFailure(reachability.server, new CredentialUnanswered());
    expect(reachability.answer(reachability.server)).toMatchObject({ kind: 'wait' });

    await daemon.intake.sendInput({ chatId, message: 'two', localId: 'L2' });
    await vi.waitFor(() => expect(w.runs).toHaveLength(2));
    expect(daemon.sessionTurns.waitOf(chatId)).toBeUndefined();
  });

  it('a process that fails to start on the server not answering waits the same way', async () => {
    const w = world();
    const { daemon, events, chatId } = await chatOn(w);
    w.script.push(new CredentialUnanswered('Work: The server did not hand over the credential'));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(waits(daemon, chatId)).toBe('outage'));
    expect(errors(events)).toEqual([]);
    expect(signedOutEvents(events)).toEqual([]);
    answered(daemon);
    await vi.waitFor(() => expect(w.runs).toHaveLength(2));
  });
});

describe('a turn the provider cannot take just now', () => {
  it('waits out a backoff, then goes on once the provider answers', async () => {
    const w = world();
    const { daemon, chatId } = await chatOn(w);
    w.script.push(new TurnFailedError('API Error: 529 overloaded_error', undefined, true));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(waits(daemon, chatId)).toBe('outage'));
    const wait = daemon.sessionTurns.waitOf(chatId)!;
    expect(wait.until).toBeGreaterThan(Date.now());
    expect(daemon.chatState.get(chatId)?.activity).toBe('idle');

    daemon.availability.reachability.noteAnswer('https://api.anthropic.com');
    await vi.waitFor(() => expect(w.runs).toHaveLength(2));
  });

  it('backs off further each time it fails again, and tries again by itself when the backoff passes', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const w = world();
    const { daemon, chatId } = await chatOn(w);
    const backoffs: number[] = [];
    for (let i = 0; i < 3; i++)
      w.script.push(new TurnFailedError('API Error: 503', undefined, true));
    for (let i = 0; i < 3; i++) {
      if (i === 0) await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
      await vi.advanceTimersByTimeAsync(10);
      expect(w.runs).toHaveLength(i + 1);
      const wait = daemon.sessionTurns.waitOf(chatId)!;
      expect(wait.reason.kind).toBe('outage');
      backoffs.push(wait.until! - Date.now());
      // Nothing is tried before it: the backoff is the owner's word.
      await vi.advanceTimersByTimeAsync(backoffs[i]! - 100);
      expect(w.runs).toHaveLength(i + 1);
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(backoffs[1]!).toBeGreaterThan(backoffs[0]!);
    expect(backoffs[2]!).toBeGreaterThan(backoffs[1]!);
  });

  it('ends a request the provider refuses for good, without waiting', async () => {
    const w = world();
    const { daemon, events, chatId } = await chatOn(w);
    w.script.push(new TurnFailedError('API Error: 400 invalid_request', undefined, false, true));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(errors(events)).toHaveLength(1));
    expect(daemon.sessionTurns.waitOf(chatId)).toBeUndefined();
    expect(daemon.chatState.get(chatId)?.activity).toBe('errored');
    expect(daemon.sessionTurns.owes(chatId)).toBe(false);
  });

  it('ends, loudly and once, a failure nobody names', async () => {
    const w = world();
    const { daemon, events, chatId } = await chatOn(w);
    w.script.push(new Error('something nobody named'));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(errors(events)).toHaveLength(1));
    await settle();
    expect(errors(events)).toHaveLength(1);
    expect(w.runs).toHaveLength(1);
  });
});

describe('a host restart', () => {
  it('finds a waiting turn at Q1 on the next host: it waits again for the same reason, then goes on', async () => {
    const w = world();
    const first = await chatOn(w);
    w.script.push(limitError(NEEDS_CREDITS, { resetsAt: NOW + 3_600_000 }));
    await first.daemon.intake.sendInput({ chatId: first.chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(waits(first.daemon, first.chatId)).toBe('limit'));
    first.daemon.shutdown();

    const next = w.start();
    next.daemon.startup.hydrate();
    await vi.waitFor(() => expect(waits(next.daemon, first.chatId)).toBe('limit'));
    expect(w.runs).toHaveLength(1);

    next.daemon.sessionTurns.resumeNow(first.chatId);
    await vi.waitFor(() => expect(w.runs).toHaveLength(2));
  });
});

describe('a side branch that waits', () => {
  async function sideBranch(w: World, o: { spentBefore?: boolean } = {}) {
    const projectsRoot = mkdtempSync(join(tmpdir(), 'patch-runner-p-'));
    const sdk = createMockSdkBackend({ claudeProjectsRoot: projectsRoot });
    const prompts: string[] = [];
    const run = sdk.run.bind(sdk);
    const credit = { out: true };
    sdk.run = (o) => {
      prompts.push(o.prompt);
      if (o.prompt.includes('side question') && credit.out) {
        return (async function* () {
          throw limitError('You have hit your limit');
        })();
      }
      return run(o);
    };
    const events: WireEvent[] = [];
    const state = testAccountState(['a1']);
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-runner-sh-'))),
      sdkBackend: withSessions(sdk),
      sessionProbe: createClaudeSessionProbe({ claudeProjectsRoot: projectsRoot }),
      ...withAvailability(
        fakeAccountService({
          resolveCredential: async (_m, turn) => ({
            ok: true as const,
            accessToken: 't',
            accountId: turn?.chosenAccountId,
          }),
        }),
        { state },
      ),
      emit: (e) => events.push(e),
      logger: silent,
      generateChatId: () => 'chat-1',
    });
    const chatId = await daemon.spawner.spawn({ folder: w.folder });
    await daemon.intake.sendInput({ chatId, message: 'first question', localId: 'l1' });
    const answer = readBack(daemon, chatId, {}).find(
      (e) => e.type === 'chat.message' && e.role === 'assistant',
    )!;
    if (o.spentBefore)
      state.ledger.mark('a1', {
        kind: 'limit',
        source: 'refusal',
        reason: 'limit',
        until: Date.now() + 3_600_000,
      });
    await sideAt(daemon, {
      chatId,
      seq: (answer as { seq: number }).seq,
      message: 'side question',
      localId: 's1',
    });
    const branchId = events
      .filter((e): e is ChatBranchesEvent => e.type === 'chat.branches')
      .at(-1)!.branches[1]!.branchId;
    return { daemon, ledger: state.ledger, chatId, branchId, credit, prompts, events };
  }

  it('draws its message while it waits to start, and the turn that goes on does not draw it again', async () => {
    const w = world();
    const s = await sideBranch(w, { spentBefore: true });
    await vi.waitFor(() =>
      expect(s.daemon.sessionTurns.waitOf(s.chatId, s.branchId)?.reason.kind).toBe('limit'),
    );
    // A side branch's frames are not broadcast: its bubble is read back from the record.
    const drawn = () =>
      readBack(s.daemon, s.chatId, { branchId: s.branchId }).filter(
        (e) =>
          e.type === 'chat.message' && e.role === 'user' && e.content.includes('side question'),
      );
    expect(s.prompts.filter((p) => p.includes('side question'))).toHaveLength(0);
    expect(drawn()).toHaveLength(1);
    s.credit.out = false;
    s.ledger.clear('a1');
    await vi.waitFor(() =>
      expect(s.prompts.filter((p) => p.includes('side question'))).toHaveLength(1),
    );
    await vi.waitFor(() =>
      expect(s.daemon.sessionTurns.waitOf(s.chatId, s.branchId)).toBeUndefined(),
    );
    expect(drawn()).toHaveLength(1);
  });

  it('waits on its own branch, leaves the chat alone, and carries on there when the account is signed back in', async () => {
    const w = world();
    const s = await sideBranch(w);
    await vi.waitFor(() =>
      expect(s.daemon.sessionTurns.waitOf(s.chatId, s.branchId)?.reason.kind).toBe('limit'),
    );
    // The chat's own status is untouched by its side track's wait.
    expect(s.daemon.sessionTurns.waitOf(s.chatId)).toBeUndefined();
    expect(s.daemon.chatState.get(s.chatId)?.activity).toBe('idle');
    const sent = () => s.prompts.filter((p) => p.includes('side question')).length;
    expect(sent()).toBe(1);

    s.credit.out = false;
    expect(s.daemon.sessionTurns.resumeNow(s.chatId)).toBe(true);
    await vi.waitFor(() => expect(sent()).toBe(2));
    await vi.waitFor(() =>
      expect(s.daemon.sessionTurns.waitOf(s.chatId, s.branchId)).toBeUndefined(),
    );
  });
});

describe('a pin changed while the turn waits on credit', () => {
  const spent = {
    kind: 'limit',
    source: 'refusal',
    reason: 'limit',
    until: NOW + 3_600_000,
  } as const;

  /** A chat pinned to a1, which is spent; a2 has credit; a3 is spent too. */
  async function pinnedAndWaiting() {
    const w = world({ accounts: ['a1', 'a2', 'a3'] });
    const t = w.start();
    t.ledger.mark('a1', spent);
    t.ledger.mark('a3', spent);
    const chatId = await t.daemon.spawner.spawn({
      folder: w.folder,
      model: MODEL_A,
      preferredAccountId: 'a1',
    });
    await t.daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(waits(t.daemon, chatId)).toBe('limit'));
    expect(lastOwed(t.events, chatId)).toMatchObject({ accountId: 'a1' });
    return { w, ...t, chatId };
  }

  /** The owed fact of every host.chat_facts for the chat stated after `from`. */
  const owedSince = (events: WireEvent[], chatId: string, from: number) =>
    events
      .slice(from)
      .flatMap((e) => (e.type === 'host.chat_facts' ? e.chats : []))
      .filter((c) => c.chatId === chatId)
      .map((c) => c.owed);

  it.each([
    ['a pin to an account with credit', 'a2'],
    ['no pin at all', null],
  ])('%s releases the turn: the next facts say nothing is owed', async (_name, pin) => {
    const { w, daemon, events, chatId } = await pinnedAndWaiting();
    const from = events.length;
    daemon.settings.setPreferredAccount(chatId, pin);
    await vi.waitFor(() => expect(w.runs).toHaveLength(1));
    const owed = owedSince(events, chatId, from);
    expect(owed[0]).toBeNull();
    await vi.waitFor(() => expect(daemon.sessionTurns.owes(chatId)).toBe(false));
  });

  it('a pin to another spent account keeps the turn owed, naming the new account', async () => {
    const { w, daemon, events, chatId } = await pinnedAndWaiting();
    const from = events.length;
    daemon.settings.setPreferredAccount(chatId, 'a3');
    await vi.waitFor(() =>
      expect(owedSince(events, chatId, from).at(-1)).toMatchObject({ accountId: 'a3' }),
    );
    expect(owedSince(events, chatId, from).every((o) => o !== null)).toBe(true);
    expect(w.runs).toHaveLength(0);
    expect(waits(daemon, chatId)).toBe('limit');
  });
});

describe('a message whose turn waits before it starts', () => {
  const spent = {
    kind: 'limit',
    source: 'refusal',
    reason: 'limit',
    until: NOW + 3_600_000,
  } as const;
  const bubbles = (events: WireEvent[], chatId: string, content: string) =>
    events.filter(
      (e) =>
        e.type === 'chat.message' &&
        e.chatId === chatId &&
        e.role === 'user' &&
        e.content.includes(content),
    );

  it('is drawn in the chat at once, and the turn that goes on does not draw it again', async () => {
    const w = world();
    const t = w.start();
    t.ledger.mark('a1', spent);
    const chatId = await t.daemon.spawner.spawn({ folder: w.folder, model: MODEL_A });
    await t.daemon.intake.sendInput({ chatId, message: 'say hello', localId: 'L1' });
    await vi.waitFor(() => expect(waits(t.daemon, chatId)).toBe('limit'));
    expect(w.runs).toHaveLength(0);
    expect(bubbles(t.events, chatId, 'say hello')).toHaveLength(1);

    t.ledger.clear('a1');
    await vi.waitFor(() => expect(w.runs).toHaveLength(1));
    await vi.waitFor(() => expect(t.daemon.sessionTurns.owes(chatId)).toBe(false));
    expect(bubbles(t.events, chatId, 'say hello')).toHaveLength(1);
    expect(t.daemon.chatLog.drawnSeqOf(chatId, 'L1')).toBeDefined();
  });
});

describe('a waiting turn that is tried again and refused again', () => {
  it('goes on waiting with the limit shown, and records no failed end', async () => {
    const w = world();
    const { daemon, events, chatId } = await chatOn(w);
    w.script.push(limitError(NEEDS_CREDITS, { resetsAt: NOW + 3_600_000 }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(waits(daemon, chatId)).toBe('limit'));

    w.script.push(limitError(NEEDS_CREDITS, { resetsAt: NOW + 3_600_000 }));
    expect(daemon.sessionTurns.resumeNow(chatId)).toBe(true);
    await vi.waitFor(() => expect(w.runs).toHaveLength(2));
    await vi.waitFor(() => expect(waits(daemon, chatId)).toBe('limit'));
    await settle(500);

    expect(waits(daemon, chatId)).toBe('limit');
    expect(lastOwed(events, chatId)).toMatchObject({ accountId: 'a1' });
    expect(daemon.sessionTurns.owes(chatId)).toBe(true);
    const ends = readBack(daemon, chatId, {}).filter((e) => e.type === 'chat.error');
    expect(ends).toEqual([]);
  });
});

describe('a waiting turn on a host that falls into a dark wake', () => {
  const owedNow = (events: WireEvent[], chatId: string) => lastFacts(events, chatId);

  it('still reads as held work, never as at rest, and is owed on the limit again once awake', async () => {
    const awake = { now: true };
    const w = world({ darkWake: { isFullyAwake: async () => awake.now } });
    const { daemon, events, chatId } = await chatOn(w);
    w.script.push(limitError(NEEDS_CREDITS, { resetsAt: NOW + 3_600_000 }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(waits(daemon, chatId)).toBe('limit'));
    expect(owedNow(events, chatId)).toMatchObject({ pending: 0, owed: { accountId: 'a1' } });

    // The Mac drops into a dark wake and something (a usage reading, a probe) has every waiting turn ask again.
    awake.now = false;
    daemon.sessionTurns.runners.kickAll();
    await vi.waitFor(() => expect(waits(daemon, chatId)).toBe('darkWake'));
    await settle(100);
    expect(owedNow(events, chatId)).toMatchObject({ pending: 1, turns: [] });
    expect(daemon.sessionTurns.owes(chatId)).toBe(true);
    expect(w.runs).toHaveLength(1);

    // A server that attaches now is told of it too: the chat is named in the snapshot, not left out as at rest.
    expect(daemon.hostFacts.snapshot().chats.find((c) => c.chatId === chatId)).toMatchObject({
      pending: 1,
    });

    awake.now = true;
    daemon.sessionTurns.runners.kickAll();
    await vi.waitFor(() => expect(waits(daemon, chatId)).toBe('limit'));
    expect(owedNow(events, chatId)).toMatchObject({ pending: 0, owed: { accountId: 'a1' } });
  });

  it('a host that attaches while a turn waits is told of it in its snapshot', async () => {
    const w = world();
    const { daemon, chatId } = await chatOn(w);
    w.script.push(limitError(NEEDS_CREDITS, { resetsAt: NOW + 3_600_000 }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await vi.waitFor(() => expect(waits(daemon, chatId)).toBe('limit'));
    const snapshot = daemon.hostFacts.snapshot();
    expect(snapshot.complete).toBe(true);
    expect(snapshot.chats.find((c) => c.chatId === chatId)).toMatchObject({
      owed: { accountId: 'a1' },
    });
  });
});
