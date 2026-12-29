import { CONTINUE_TEXT } from '@patch/wire';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  LiveSettings,
  ProviderSession,
  SessionEvent,
  SessionMessage,
  Takes,
} from '../src/providers/session.js';
import {
  ChatSession,
  IDLE_CLOSE_MS,
  MAX_OUTPUT_BYTES,
  NEVER_RUN,
  TOKEN_EXPIRY_MARGIN_MS,
  type SessionObserver,
} from '../src/session/ChatSession.js';
import { chooseWhatToSend } from '../src/chat/runner/sessionHolds.js';
import { KEPT_FINISHED, Ledger, messageUuid } from '../src/session/ledger.js';
import { SessionRegistry } from '../src/session/registry.js';
import { specHash, type SessionSpec } from '../src/session/spec.js';

class FakeProvider implements ProviderSession {
  handler: (e: SessionEvent) => void = () => undefined;
  sent: SessionMessage[] = [];
  cancelled: string[] = [];
  closed = false;
  bytes = 0;
  cancellable = true;
  takes: Takes = { steer: true, afterTurn: true };
  given = new Set<string>();
  onEvent(h: (e: SessionEvent) => void): void {
    this.handler = h;
  }
  send(m: SessionMessage): void {
    this.sent.push(m);
  }
  cancel(uuid: string): Promise<boolean> {
    if (this.cancellable) this.cancelled.push(uuid);
    return Promise.resolve(this.cancellable);
  }
  stop(): Promise<void> {
    this.stopped = true;
    return Promise.resolve();
  }
  stopped = false;
  settledTimes = 0;
  markSettled(): void {
    this.settledTimes++;
    order.push('markSettled');
  }
  interrupted = 0;
  interrupt(): Promise<void> {
    this.interrupted++;
    return Promise.resolve();
  }
  readonly applied: LiveSettings[] = [];
  settings(changed: LiveSettings): Promise<void> {
    this.applied.push(changed);
    return Promise.resolve();
  }
  outputBytes(): number {
    return this.bytes;
  }
  close(): void {
    this.closed = true;
    queueMicrotask(() => this.emit({ type: 'exited', code: 0, signal: null }));
  }
  emit(e: SessionEvent): void {
    this.handler(e);
  }
  crash(detail?: string): void {
    this.emit({
      type: 'exited',
      code: 1,
      signal: null,
      ...(detail === undefined ? {} : { detail }),
    });
  }
}

let dir: string;
let now: number;
let order: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'chat-session-'));
  now = 1_000_000;
  order = [];
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const baseSpec: SessionSpec = {
  cwd: '/w',
  accountId: 'a',
  disabledTools: [],
  systemPrompt: undefined,
  resumeSessionId: undefined,
  fork: undefined,
  settingSources: undefined,
  effort: undefined,
  restricted: false,
  controlContract: 2,
};

let harnesses = 0;
function harness(
  over: {
    expiresAt?: number;
    idleCloseMs?: number;
    stopGraceMs?: number;
    keepWarm?: boolean;
    ledgerPath?: string;
    live?: () => LiveSettings;
    startedLive?: LiveSettings;
    takes?: Takes;
    spec?: SessionSpec;
  } = {},
) {
  const ledger = new Ledger(
    over.ledgerPath ?? join(dir, `session-${harnesses++}.json`),
    'b0',
    () => now,
  );
  const procs: FakeProvider[] = [];
  const calls = {
    settle: 0,
    started: [] as string[],
    failed: [] as string[],
    gaveUp: [] as { ids: string[]; code: number | null; detail?: string }[],
    startFailed: [] as { ids: string[]; error: string }[],
    get order() {
      return order;
    },
  };
  let deaths = 0;
  const observer: SessionObserver = {
    started: (e) => void calls.started.push(e.localId),
    output: () => undefined,
    settle: () => {
      deaths = 0;
      calls.settle++;
      order.push('settle');
    },
    died: (es, exit) => {
      // The runner's rule: three deaths in a row and the turn is given up on.
      if (++deaths < 3) return true;
      deaths = 0;
      calls.gaveUp.push({
        ids: ledger.in('accepted').map((e) => e.localId),
        code: exit.code,
        ...(exit.detail === undefined ? {} : { detail: exit.detail }),
      });
      return false;
    },
    failed: (f) => {
      calls.failed.push(f.error.message);
      return false;
    },
    failureSettled: () => undefined,
    requiresAction: () => undefined,
    startFailed: (es, err) => {
      calls.startFailed.push({ ids: es.map((e) => e.localId), error: err.message });
      return false;
    },
  };
  let wanted: SessionSpec = over.spec ?? baseSpec;
  const session = new ChatSession({
    chatId: 'c1',
    ledger,
    admit: () => {
      chooseWhatToSend(ledger, { model: undefined, sessionId: wanted.resumeSessionId });
      return Promise.resolve({ accountId: undefined });
    },
    start: () => {
      const provider = new FakeProvider();
      if (over.takes !== undefined) provider.takes = over.takes;
      procs.push(provider);
      return Promise.resolve({
        provider,
        spec: wanted,
        live: over.startedLive ?? {},
        credentialExpiresAt: over.expiresAt,
      });
    },
    wantedSpec: () => wanted,
    wantedLive: () => over.live?.() ?? {},
    inLog: () => false,
    observer,
    now: () => now,
    keepWarm: () => over.keepWarm ?? true,
    ...(over.idleCloseMs !== undefined ? { idleCloseMs: over.idleCloseMs } : {}),
    ...(over.stopGraceMs !== undefined ? { stopGraceMs: over.stopGraceMs } : {}),
  });
  return {
    ledger,
    procs,
    calls,
    session,
    wantSpec: (next: SessionSpec) => {
      wanted = next;
    },
  };
}

const uuidOf = messageUuid;

/** What the agent says as it works through a message start to finish. */
function work(p: FakeProvider, ...ids: string[]): void {
  for (const id of ids) {
    p.emit({ type: 'started', uuid: uuidOf(id) });
    p.emit({ type: 'completed', uuid: uuidOf(id) });
  }
}

describe('ledger', () => {
  it('names a message by a stable version-5 uuid of its localId', () => {
    expect(messageUuid('a')).toBe(messageUuid('a'));
    expect(messageUuid('a')).not.toBe(messageUuid('b'));
    expect(messageUuid('a')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('moves entries forward only, so a replayed event changes nothing', () => {
    const l = new Ledger(join(dir, 'session.json'), 'b0', () => now);
    l.accept({ localId: 'a', uuid: uuidOf('a'), mode: 'normal', content: 'hi' });
    expect(l.advance(uuidOf('a'), 'started')?.state).toBe('started');
    expect(l.advance(uuidOf('a'), 'handed')).toBeUndefined();
    expect(l.advance(uuidOf('a'), 'started')).toBeUndefined();
    expect(l.advance(uuidOf('a'), 'completed')?.state).toBe('completed');
    expect(l.advance(uuidOf('a'), 'cancelled')).toBeUndefined();
  });

  it('is on disk before accept returns, and a duplicate is not written twice', () => {
    const path = join(dir, 'session.json');
    const l = new Ledger(path, 'b0', () => now);
    expect(l.accept({ localId: 'a', uuid: uuidOf('a'), mode: 'normal', content: 'hi' })).toBe(
      'new',
    );
    expect(l.accept({ localId: 'a', uuid: uuidOf('a'), mode: 'normal', content: 'again' })).toBe(
      'duplicate',
    );
    const onDisk = JSON.parse(readFileSync(path, 'utf8')) as { entries: { content: string }[] };
    expect(onDisk.entries.map((e) => e.content)).toEqual(['hi']);
    expect(new Ledger(path, 'b0', () => now).has('a')).toBe(true);
  });

  it('keeps only the newest finished entries', () => {
    const l = new Ledger(join(dir, 'session.json'), 'b0', () => now);
    for (let i = 0; i < KEPT_FINISHED + 5; i++) {
      l.accept({ localId: `m${i}`, uuid: uuidOf(`m${i}`), mode: 'normal', content: 'x' });
      l.advance(uuidOf(`m${i}`), 'completed');
    }
    expect(l.has('m0')).toBe(false);
    expect(l.has(`m${KEPT_FINISHED + 4}`)).toBe(true);
  });
});

describe('spec hash', () => {
  const base: SessionSpec = {
    cwd: '/w',
    accountId: 'a',
    disabledTools: ['x', 'y'],
    systemPrompt: 'p',
    resumeSessionId: 's',
    fork: undefined,
    settingSources: ['user'],
    effort: 'low',
    restricted: false,
    controlContract: 2,
  };
  it('is the same for the same spec whatever the order of its lists', () => {
    expect(specHash({ ...base, disabledTools: ['y', 'x'] })).toBe(specHash(base));
  });
  it.each([
    ['cwd', { cwd: '/other' }],
    ['restricted', { restricted: true }],
    ['account', { accountId: 'b' }],
    ['disabled tools', { disabledTools: ['x'] }],
    ['system prompt', { systemPrompt: 'q' }],
    ['resumed session', { resumeSessionId: 't' }],
    ['fork', { fork: { throughNativeId: 'n' } }],
    ['setting sources', { settingSources: ['project'] }],
    ['effort', { effort: 'high' }],
  ])('changes with the %s', (_n, change) => {
    expect(specHash({ ...base, ...change })).not.toBe(specHash(base));
  });
});

describe('ChatSession', () => {
  it('tells the running process of a changed model or mode before the message that follows, and only then', async () => {
    let wanted: LiveSettings = { model: 'm1', permissionMode: 'auto' };
    const h = harness({ live: () => wanted, startedLive: { model: 'm1', permissionMode: 'auto' } });
    await h.session.send({ localId: 'a', content: '1' });
    expect(h.procs[0]!.applied).toEqual([]);
    h.procs[0]!.emit({ type: 'idle' });
    wanted = { model: 'm2', permissionMode: 'auto' };
    await h.session.send({ localId: 'b', content: '2' });
    expect(h.procs).toHaveLength(1);
    expect(h.procs[0]!.applied).toEqual([{ model: 'm2' }]);
    expect(h.procs[0]!.sent.map((m) => m.localId)).toEqual(['a', 'b']);
  });

  it('starts one process for messages sent together and hands each over in order', async () => {
    const { session, procs, ledger } = harness();
    await Promise.all([
      session.send({ localId: 'a', content: '1' }),
      session.send({ localId: 'b', content: '2' }),
      session.send({ localId: 'c', content: '3' }),
    ]);
    expect(procs).toHaveLength(1);
    expect(procs[0]!.sent.map((m) => m.localId)).toEqual(['a', 'b', 'c']);
    expect(ledger.in('handed')).toHaveLength(3);
    expect(session.state).toBe('busy');
  });

  it('says what a message is in front of it and after it, keeping a leading command first, without changing what the ledger holds', async () => {
    const { session, procs, ledger } = harness();
    await session.send({ localId: 'a', content: '/triage\n\ngo' }, 'normal', {
      whenIdle: 'Automatic:\n\n',
      after: '\n\nEvent',
    });
    expect(procs[0]!.sent.map((m) => m.content)).toEqual(['/triage Automatic:\n\ngo\n\nEvent']);
    expect(ledger.in('handed')[0]?.content).toBe('/triage\n\ngo');
  });

  it('re-acks a localId it already holds without running it again', async () => {
    const { session, procs } = harness();
    expect(await session.send({ localId: 'a', content: '1' })).toBe('accepted');
    expect(await session.send({ localId: 'a', content: '1' })).toBe('duplicate');
    expect(procs[0]!.sent).toHaveLength(1);
  });

  it('settles only at idle with nothing still handed over', async () => {
    const { session, procs, calls } = harness();
    await session.send({ localId: 'a', content: '1' });
    const p = procs[0]!;
    await session.send({ localId: 'b', content: '2' });
    p.emit({ type: 'started', uuid: uuidOf('a') });
    p.emit({ type: 'idle' });
    expect(calls.settle).toBe(0);
    expect(session.state).toBe('busy');
    p.emit({ type: 'started', uuid: uuidOf('b') });
    p.emit({ type: 'completed', uuid: uuidOf('a') });
    p.emit({ type: 'completed', uuid: uuidOf('b') });
    p.emit({ type: 'idle' });
    expect(calls.settle).toBe(1);
    expect(p.settledTimes).toBe(1);
    expect(calls.order).toEqual(['markSettled', 'settle']);
    expect(session.state).toBe('idle');
  });

  it('closes an hour after going idle, and going busy again resets the deadline', async () => {
    vi.useFakeTimers();
    const { session, procs } = harness();
    await session.send({ localId: 'a', content: '1' });
    const p = procs[0]!;
    work(p, 'a');
    p.emit({ type: 'idle' });
    await vi.advanceTimersByTimeAsync(IDLE_CLOSE_MS - 1000);
    expect(p.closed).toBe(false);
    await session.send({ localId: 'b', content: '2' });
    await vi.advanceTimersByTimeAsync(IDLE_CLOSE_MS + 1000);
    expect(p.closed).toBe(false);
    work(p, 'b');
    p.emit({ type: 'idle' });
    await vi.advanceTimersByTimeAsync(IDLE_CLOSE_MS - 1000);
    expect(p.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(p.closed).toBe(true);
    expect(session.state).toBe('closed');
  });

  it('starts a new process only after the old one has exited', async () => {
    const { session, procs } = harness();
    await session.send({ localId: 'a', content: '1' });
    const first = procs[0]!;
    first.close = () => {
      first.closed = true;
    };
    const closing = session.close('settings');
    const next = session.send({ localId: 'b', content: '2' });
    await Promise.resolve();
    expect(procs).toHaveLength(1);
    first.emit({ type: 'exited', code: 0, signal: null });
    await closing;
    await next;
    expect(procs).toHaveLength(2);
    expect(procs[1]!.sent.map((m) => m.localId)).toEqual(['a', 'b']);
  });

  it('closes at settle when the credential is within the margin, and not otherwise', async () => {
    const near = harness({ expiresAt: now + TOKEN_EXPIRY_MARGIN_MS - 1 });
    await near.session.send({ localId: 'a', content: '1' });
    work(near.procs[0]!, 'a');
    near.procs[0]!.emit({ type: 'idle' });
    await Promise.resolve();
    expect(near.procs[0]!.closed).toBe(true);

    const far = harness({ expiresAt: now + TOKEN_EXPIRY_MARGIN_MS * 4 });
    await far.session.send({ localId: 'a', content: '1' });
    work(far.procs[0]!, 'a');
    far.procs[0]!.emit({ type: 'idle' });
    expect(far.procs[0]!.closed).toBe(false);

    const none = harness();
    await none.session.send({ localId: 'a', content: '1' });
    work(none.procs[0]!, 'a');
    none.procs[0]!.emit({ type: 'idle' });
    expect(none.procs[0]!.closed).toBe(false);
  });

  it('closes at settle when the output log has grown too large', async () => {
    const h = harness();
    await h.session.send({ localId: 'a', content: '1' });
    h.procs[0]!.bytes = MAX_OUTPUT_BYTES + 1;
    work(h.procs[0]!, 'a');
    h.procs[0]!.emit({ type: 'idle' });
    expect(h.procs[0]!.closed).toBe(true);
  });

  it('defers a restart-only close to the next settle', async () => {
    const h = harness();
    await h.session.send({ localId: 'a', content: '1' });
    await h.session.closeWhenIdle('settings');
    expect(h.procs[0]!.closed).toBe(false);
    work(h.procs[0]!, 'a');
    h.procs[0]!.emit({ type: 'idle' });
    expect(h.procs[0]!.closed).toBe(true);
  });

  it('stop withdraws handed messages the agent has not started, then interrupts', async () => {
    const h = harness();
    await h.session.send({ localId: 'a', content: '1' });
    await h.session.send({ localId: 'b', content: '2' });
    h.procs[0]!.emit({ type: 'started', uuid: uuidOf('a') });
    await h.session.stop();
    expect(h.procs[0]!.cancelled).toEqual([uuidOf('b')]);
    expect(h.procs[0]!.stopped).toBe(true);
    expect(h.ledger.in('cancelled').map((e) => e.localId)).toEqual(['b']);
    expect(h.ledger.in('started').map((e) => e.localId)).toEqual(['a']);
  });

  it('stop withdraws a message the agent would not give back once its process is ended', async () => {
    const h = harness({ stopGraceMs: 5 });
    await h.session.send({ localId: 'a', content: '1' });
    const p = h.procs[0]!;
    p.cancellable = false;
    p.stop = () => new Promise<void>(() => undefined);
    const withdrawn = await h.session.stop();
    expect(p.closed).toBe(true);
    expect(withdrawn.map((e) => e.localId)).toEqual(['a']);
    expect(h.session.owes()).toBe(false);
  });

  it('cancel refuses a message the agent already started', async () => {
    const h = harness();
    await h.session.send({ localId: 'a', content: '1' });
    h.procs[0]!.cancellable = false;
    expect(await h.session.cancel('a')).toBe(false);
    expect(h.ledger.in('handed')).toHaveLength(1);
  });

  it("after a crash re-sends what was not started under the same uuid and continues what was started on the provider's session", async () => {
    const h = harness({ spec: { ...baseSpec, resumeSessionId: 's' } });
    await h.session.send({ localId: 'a', content: '1' });
    await h.session.send({ localId: 'b', content: '2' });
    h.procs[0]!.emit({ type: 'started', uuid: uuidOf('a') });
    h.procs[0]!.crash();
    await vi.waitFor(() => expect(h.procs).toHaveLength(2));
    // The agent's turn is ended quietly, never failed, and what it began is carried on, not sent again.
    expect(h.calls.failed).toEqual([]);
    expect(h.procs[1]!.sent.map((m) => m.localId)).toEqual(['continue:a', 'b']);
    expect(h.procs[1]!.sent.some((m) => m.uuid === uuidOf('a'))).toBe(false);
  });

  it('after a crash, sends again what the provider never named a session for, under a new uuid', async () => {
    const h = harness();
    await h.session.send({ localId: 'a', content: '1' });
    h.procs[0]!.emit({ type: 'started', uuid: uuidOf('a') });
    h.procs[0]!.crash();
    await vi.waitFor(() => expect(h.procs).toHaveLength(2));
    expect(h.procs[1]!.sent.map((m) => m.localId)).toEqual(['a']);
    expect(h.procs[1]!.sent[0]!.uuid).not.toBe(uuidOf('a'));
  });

  it('a message the agent says it is done with, having never begun it, has failed', async () => {
    const h = harness();
    await h.session.send({ localId: 'a', content: '1' });
    h.procs[0]!.emit({ type: 'completed', uuid: uuidOf('a') });
    await vi.waitFor(() => expect(h.calls.failed).toEqual([NEVER_RUN]));
    expect(h.ledger.in('handed', 'started')).toEqual([]);
  });

  it('a failure that is only the process having been killed is carried on by a new process, not reported', async () => {
    const h = harness({ spec: { ...baseSpec, resumeSessionId: 's' } });
    await h.session.send({ localId: 'a', content: '1' });
    h.procs[0]!.emit({ type: 'started', uuid: uuidOf('a') });
    h.procs[0]!.emit({
      type: 'failed',
      failure: {
        error: new Error('Claude Code process terminated by signal SIGKILL'),
      },
    });
    await vi.waitFor(() => expect(h.procs).toHaveLength(2));
    expect(h.calls.failed).toEqual([]);
    expect(h.procs[1]!.sent.map((m) => m.localId)).toEqual(['continue:a']);
  });

  it('tries three times in all on a process that keeps dying before it starts anything, then gives up', async () => {
    const h = harness();
    await h.session.send({ localId: 'a', content: '1' });
    h.procs[0]!.crash();
    await vi.waitFor(() => expect(h.procs).toHaveLength(2));
    h.procs[1]!.crash();
    await vi.waitFor(() => expect(h.procs).toHaveLength(3));
    expect(h.calls.gaveUp).toEqual([]);
    h.procs[2]!.crash();
    await new Promise((r) => setTimeout(r, 20));
    expect(h.procs).toHaveLength(3);
    expect(h.ledger.in('accepted')).toHaveLength(1);
    expect(h.calls.gaveUp).toEqual([{ ids: ['a'], code: 1 }]);
  });

  it('tells the owner why the process died when it gives up', async () => {
    const h = harness();
    await h.session.send({ localId: 'a', content: '1' });
    h.procs[0]!.crash();
    await vi.waitFor(() => expect(h.procs).toHaveLength(2));
    h.procs[1]!.crash();
    await vi.waitFor(() => expect(h.procs).toHaveLength(3));
    h.procs[2]!.crash('ENOSPC: no space left on device');
    await vi.waitFor(() => expect(h.calls.gaveUp).toHaveLength(1));
    expect(h.calls.gaveUp[0]!.detail).toBe('ENOSPC: no space left on device');
  });

  it('gives up on a message that kills its process every time it is carried on, however far it gets', async () => {
    const h = harness({ spec: { ...baseSpec, resumeSessionId: 's' } });
    await h.session.send({ localId: 'a', content: '1' });
    h.procs[0]!.emit({ type: 'started', uuid: uuidOf('a') });
    h.procs[0]!.crash();
    await vi.waitFor(() => expect(h.procs).toHaveLength(2));
    h.procs[1]!.emit({ type: 'started', uuid: uuidOf('continue:a') });
    h.procs[1]!.crash();
    await vi.waitFor(() => expect(h.procs).toHaveLength(3));
    h.procs[2]!.emit({ type: 'started', uuid: uuidOf('continue:a') });
    h.procs[2]!.crash();
    await new Promise((r) => setTimeout(r, 20));
    expect(h.procs).toHaveLength(3);
    expect(h.calls.gaveUp).toHaveLength(1);
  });

  it('a new message after giving up is a fresh try', async () => {
    const h = harness();
    await h.session.send({ localId: 'a', content: '1' });
    h.procs[0]!.crash();
    await vi.waitFor(() => expect(h.procs).toHaveLength(2));
    h.procs[1]!.crash();
    await h.session.send({ localId: 'b', content: '2' });
    expect(h.procs).toHaveLength(3);
    expect(h.procs[2]!.sent.map((m) => m.localId)).toEqual(['a', 'b']);
  });

  it('closes a process that reports a failure and says so once; what it was only handed goes to the next process', async () => {
    const h = harness();
    await h.session.send({ localId: 'a', content: '1' });
    await h.session.send({ localId: 'b', content: '2' });
    h.procs[0]!.emit({ type: 'started', uuid: uuidOf('a') });
    h.procs[0]!.emit({
      type: 'failed',
      failure: { error: new Error('limit') },
    });
    expect(h.procs[0]!.closed).toBe(true);
    await vi.waitFor(() => expect(h.procs).toHaveLength(2));
    expect(h.calls.failed).toEqual(['limit']);
    expect(h.procs[1]!.sent.map((m) => m.localId)).toEqual(['b']);
  });

  it('a process that fails before it begins what it was handed fails that turn, and does not start another', async () => {
    const h = harness();
    await h.session.send({ localId: 'a', content: '1' });
    h.procs[0]!.emit({
      type: 'failed',
      failure: { error: new Error('could not reach the turn runner') },
    });
    h.procs[0]!.emit({ type: 'exited', code: null, signal: null });
    await new Promise((r) => setTimeout(r, 20));
    expect(h.calls.started).toEqual(['a']);
    expect(h.calls.failed).toEqual(['could not reach the turn runner']);
    expect(h.procs).toHaveLength(1);
    expect(h.ledger.in('accepted', 'handed', 'started')).toEqual([]);
  });

  it('adopts a surviving process as busy while the ledger holds started work, idle otherwise', async () => {
    const busy = harness();
    busy.ledger.accept({ localId: 'a', uuid: uuidOf('a'), mode: 'normal', content: '1' });
    busy.ledger.advance(uuidOf('a'), 'started');
    await busy.session.resume({ provider: new FakeProvider(), spec: baseSpec, live: {} });
    expect(busy.session.state).toBe('busy');
    const idle = harness();
    await idle.session.resume({ provider: new FakeProvider(), spec: baseSpec, live: {} });
    expect(idle.session.state).toBe('idle');
  });
  it('holds a message that needs a differently started process until the agent settles, then starts a new one', async () => {
    const h = harness();
    await h.session.send({ localId: 'a', content: '1' });
    h.wantSpec({ ...baseSpec, cwd: '/elsewhere' });
    const next = h.session.send({ localId: 'b', content: '2' });
    await Promise.resolve();
    expect(h.procs[0]!.sent.map((m) => m.localId)).toEqual(['a']);
    work(h.procs[0]!, 'a');
    h.procs[0]!.emit({ type: 'idle' });
    await next;
    expect(h.procs).toHaveLength(2);
    expect(h.procs[1]!.sent.map((m) => m.localId)).toEqual(['b']);
  });

  it('cuts a turn short for a "now" that needs a differently started process', async () => {
    const h = harness();
    await h.session.send({ localId: 'a', content: '1' });
    h.wantSpec({ ...baseSpec, restricted: true });
    const next = h.session.send({ localId: 'n', content: 'now' }, 'now');
    await vi.waitFor(() => expect(h.procs[0]!.interrupted).toBe(1));
    work(h.procs[0]!, 'a');
    h.procs[0]!.emit({ type: 'idle' });
    await next;
    expect(h.procs[1]!.sent.map((m) => m.localId)).toEqual(['n']);
  });

  it('withdraws the messages that asked for a process that could not start, and says why', async () => {
    const h = harness();
    const failing = new ChatSession({
      chatId: 'c1',
      ledger: h.ledger,
      admit: () => Promise.resolve({ accountId: undefined }),
      start: () => Promise.reject(new Error('no credential')),
      wantedSpec: () => baseSpec,
      wantedLive: () => ({}),
      inLog: () => false,
      observer: {
        started: () => undefined,
        output: () => undefined,
        settle: () => undefined,
        died: () => false,
        failed: () => false,
        failureSettled: () => undefined,
        requiresAction: () => undefined,
        startFailed: (es, err) => {
          h.calls.startFailed.push({ ids: es.map((e) => e.localId), error: err.message });
          return false;
        },
      },
      now: () => now,
      keepWarm: () => true,
    });
    await failing.send({ localId: 'a', content: '1' });
    await failing.send({ localId: 'b', content: '2' });
    expect(h.calls.startFailed).toEqual([
      { ids: ['a'], error: 'no credential' },
      { ids: ['b'], error: 'no credential' },
    ]);
    expect(h.ledger.in('accepted', 'handed')).toEqual([]);
    expect(failing.state).toBe('closed');
  });
});

describe('an agent that cannot take a message while it works', () => {
  const noSteer = { steer: false, afterTurn: false };

  it('holds what arrives mid-work in the ledger and hands it over when the agent is idle', async () => {
    const h = harness({ takes: noSteer });
    await h.session.send({ localId: 'a', content: '1' });
    const p = h.procs[0]!;
    await h.session.send({ localId: 'b', content: '2' });
    await h.session.send({ localId: 'c', content: '3' });
    expect(p.sent.map((m) => m.uuid)).toEqual([uuidOf('a')]);
    expect(h.ledger.in('accepted').map((e) => e.localId)).toEqual(['b', 'c']);
    work(p, 'a');
    p.emit({ type: 'idle' });
    expect(p.sent.map((m) => m.uuid)).toEqual([uuidOf('a'), uuidOf('b')]);
    work(p, 'b');
    p.emit({ type: 'idle' });
    expect(p.sent.map((m) => m.uuid)).toEqual([uuidOf('a'), uuidOf('b'), uuidOf('c')]);
    expect(h.calls.settle).toBe(0);
    work(p, 'c');
    p.emit({ type: 'idle' });
    expect(h.calls.settle).toBe(1);
  });

  it('lets a person cancel a held message, and a stop drops what is held', async () => {
    const h = harness({ takes: noSteer });
    await h.session.send({ localId: 'a', content: '1' });
    const p = h.procs[0]!;
    p.emit({ type: 'started', uuid: uuidOf('a') });
    await h.session.send({ localId: 'b', content: '2' });
    await h.session.send({ localId: 'c', content: '3' });
    expect(await h.session.cancel('b')).toBe(true);
    expect(p.cancelled).toEqual([]);
    const withdrawn = await h.session.stop();
    expect(withdrawn.map((e) => e.localId)).toEqual(['c']);
    expect(p.sent.map((m) => m.uuid)).toEqual([uuidOf('a')]);
  });

  it('hands a send-now straight in', async () => {
    const h = harness({ takes: noSteer });
    await h.session.send({ localId: 'a', content: '1' });
    await h.session.send({ localId: 'n', content: 'now' }, 'now');
    expect(h.procs[0]!.sent.map((m) => m.uuid)).toEqual([uuidOf('a'), uuidOf('n')]);
  });

  it('holds only an after-turn message when the agent steers but cannot hold one', async () => {
    const h = harness({ takes: { steer: true, afterTurn: false } });
    await h.session.send({ localId: 'a', content: '1' });
    const p = h.procs[0]!;
    await h.session.send({ localId: 'b', content: '2' });
    await h.session.send({ localId: 'c', content: '3' }, 'afterTurn');
    expect(p.sent.map((m) => m.uuid)).toEqual([uuidOf('a'), uuidOf('b')]);
    work(p, 'a', 'b');
    p.emit({ type: 'idle' });
    expect(p.sent.map((m) => m.uuid)).toEqual([uuidOf('a'), uuidOf('b'), uuidOf('c')]);
  });
});

describe('resuming after a restart', () => {
  it('writes into a surviving process what was accepted but never handed to it', async () => {
    const h = harness();
    h.ledger.accept({ localId: 'a', uuid: uuidOf('a'), mode: 'normal', content: '1' });
    const survivor = new FakeProvider();
    await h.session.resume({ provider: survivor, spec: baseSpec, live: {} });
    expect(survivor.sent.map((m) => m.uuid)).toEqual([uuidOf('a')]);
    expect(h.session.state).toBe('busy');
  });

  it('hands a surviving process again only what its record does not show it was given', async () => {
    const h = harness();
    for (const id of ['a', 'b']) {
      h.ledger.accept({ localId: id, uuid: uuidOf(id), mode: 'normal', content: id });
      h.ledger.advance(uuidOf(id), 'handed');
    }
    const survivor = new FakeProvider();
    survivor.given.add(uuidOf('a'));
    await h.session.resume({ provider: survivor, spec: baseSpec, live: {} });
    expect(survivor.sent.map((m) => m.uuid)).toEqual([uuidOf('b')]);
    expect(h.ledger.in('handed').map((e) => e.localId)).toEqual(['a', 'b']);
  });

  it('starts a new process for what is owed when the idle survivor was started differently', async () => {
    const h = harness();
    h.ledger.accept({ localId: 'a', uuid: uuidOf('a'), mode: 'normal', content: '1' });
    const survivor = new FakeProvider();
    await h.session.takeOver(async () => ({
      provider: survivor,
      spec: { ...baseSpec, controlContract: 1 },
      live: {},
    }));
    await new Promise((r) => setTimeout(r, 50));
    expect([survivor.closed, h.procs.length, h.session.state]).toEqual([true, 1, 'busy']);
  });

  const leftByLastHost = (): string => {
    const ledgerPath = join(dir, `left-by-the-last-host-${harnesses++}.json`);
    const previous = new Ledger(ledgerPath, 'b0', () => now);
    for (const id of ['a', 'b', 'c'])
      previous.accept({ localId: id, uuid: uuidOf(id), mode: 'normal', content: id });
    previous.advance(uuidOf('a'), 'handed');
    previous.advance(uuidOf('a'), 'started');
    previous.advance(uuidOf('b'), 'handed');
    return ledgerPath;
  };

  it('without a survivor re-sends what was not started verbatim, and continues what was, ahead of the rest', async () => {
    const h = harness({
      ledgerPath: leftByLastHost(),
      spec: { ...baseSpec, resumeSessionId: 's' },
    });
    await h.session.resume(undefined);
    expect(h.procs).toHaveLength(1);
    expect(h.procs[0]!.sent.map((m) => [m.localId, m.content])).toEqual([
      ['continue:a', CONTINUE_TEXT],
      ['b', 'b'],
      ['c', 'c'],
    ]);
    expect(h.ledger.in('completed').map((e) => e.localId)).toEqual(['a']);
  });

  it('what the provider never named a session for is sent again, since it holds nothing of it', async () => {
    const h = harness({ ledgerPath: leftByLastHost() });
    await h.session.resume(undefined);
    expect(h.procs[0]!.sent.map((m) => [m.localId, m.content])).toEqual([
      ['a', 'a'],
      ['b', 'b'],
      ['c', 'c'],
    ]);
  });

  it('starts nothing when nothing is owed', async () => {
    const h = harness();
    await h.session.resume(undefined);
    expect(h.procs).toHaveLength(0);
  });

  it('a runner that was live when looked at but is gone when taken over is carried on by a new process, not left busy', async () => {
    const h = harness({
      ledgerPath: leftByLastHost(),
      spec: { ...baseSpec, resumeSessionId: 's' },
    });
    await h.session.takeOver(() =>
      Promise.reject(new Error('durable claude session: nothing to reattach to for chat c')),
    );
    expect(h.procs).toHaveLength(1);
    expect(h.procs[0]!.sent.map((m) => m.localId)).toEqual(['continue:a', 'b', 'c']);
    expect(h.session.state).toBe('busy');
  });
});

describe('SessionRegistry', () => {
  it('closes the session that has been idle longest first under memory pressure', async () => {
    const made: Record<string, ReturnType<typeof harness>> = {};
    const registry = new SessionRegistry((id) => {
      made[id] = harness();
      return made[id]!.session;
    });
    for (const id of ['a', 'b', 'c']) {
      await registry.open(id, 'root').send({ localId: `${id}1`, content: 'x' });
    }
    work(made['b']!.procs[0]!, 'b1');
    made['b']!.procs[0]!.emit({ type: 'idle' });
    work(made['a']!.procs[0]!, 'a1');
    made['a']!.procs[0]!.emit({ type: 'idle' });
    expect(await registry.releaseMemory()).toBe('b');
    expect(await registry.releaseMemory()).toBe('a');
    expect(await registry.releaseMemory()).toBeUndefined();
    expect(made['c']!.procs[0]!.closed).toBe(false);
  });
});

describe('a restricted turn', () => {
  const outside = { job: { kind: 'job' as const, jobId: 'j', mark: 'm' } };

  it('waits for the running turn instead of joining it, and is not joined', async () => {
    const { session, procs } = harness();
    await session.send({ localId: 'mine', content: 'a' });
    await session.send({ localId: 'outside', content: 'b' }, 'normal', outside);
    expect(procs[0]!.sent.map((m) => m.localId)).toEqual(['mine']);
  });

  it('sets the mode of its own turn only when it is handed over', async () => {
    const { session, procs } = harness({
      startedLive: { permissionMode: 'bypassPermissions' },
      live: () => ({ permissionMode: 'auto' }),
    });
    await session.send({ localId: 'outside', content: 'b' }, 'normal', outside);
    await session.send({ localId: 'mine', content: 'a' });
    expect(procs[0]!.sent.map((m) => m.localId)).toEqual(['outside']);
    expect(procs[0]!.applied).toEqual([{ permissionMode: 'auto' }]);
  });
});
