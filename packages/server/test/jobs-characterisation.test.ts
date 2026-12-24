// What the dispatcher does, scenario by scenario, as the ordered trace of every
// frame it sends a host, every run row it writes and every outage notice it
// raises. The snapshot is the equivalence check for restructuring the dispatcher:
// a refactor that changes any of it shows up as a diff here, whichever internal
// module the change was in.
//
// Time is faked and ids are sequential, so a trace is the same on every run.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { ensureChatId } from '@patch/wire/jobs';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { withStatus } from './support/turn-facts.js';
import { JobDispatcher, type DispatcherOptions } from '../src/jobs/dispatcher.js';
import type { JobsInterface } from '../src/jobs/types.js';
import { StatusFeed } from './helpers/status-feed.js';
import { JobLogs } from '../src/jobs/logs.js';
import type { Job } from '../src/jobs/types.js';

const JOB = 'j_00000000000000000000000012';
const OTHER = 'j_00000000000000000000000013';
const MONDAY_NOON = Date.UTC(2026, 0, 5, 12, 0, 0);
const MINUTE = 60_000;
const WINDOW_OPEN = MONDAY_NOON + 21.5 * 60 * MINUTE;

function job(over: Partial<Job> = {}): Job {
  return {
    id: JOB,
    name: 'nightly',
    enabled: true,
    trigger: { type: 'cron', expression: '* * * * *' },
    filter: null,
    action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go {{payload.n}}' },
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}
const continueJob = (over: Partial<Job> = {}, key?: string): Job =>
  job({
    action: {
      type: 'continue',
      hostId: 'd1',
      folder: '/work',
      prompt: 'update {{payload.n}}',
      ...(key !== undefined ? { key } : {}),
    },
    ...over,
  });
const scriptJob = (over: Partial<Job> = {}): Job =>
  job({
    action: { type: 'script', hostId: 'd1', folder: '/work', command: 'tick.sh' },
    ...over,
  });
const messageJob = (): Job =>
  job({ action: { type: 'message', chatId: 'chat-x', prompt: 'ping {{payload.n}}' } });

const ev = (e: Record<string, unknown>): WireEvent => e as unknown as WireEvent;
const spawned = (chatId: string): WireEvent =>
  ev({ type: 'chat.spawned', chatId, hostId: 'd1', folder: '/work' });
const state = (chatId: string, activity: string): WireEvent =>
  ev(withStatus({ type: 'chat.state', chatId, hostId: 'd1', activity, lastUpdated: 1 }));
const refused = (chatId: string, code = 'folder_not_found', rejectedLocalId?: string): WireEvent =>
  ev({
    type: 'chat.error',
    chatId,
    error: { code, message: code },
    seq: -1,
    ...(rejectedLocalId !== undefined ? { rejectedLocalId } : {}),
  });
const execResult = (fireId: string, over: Record<string, unknown> = {}): WireEvent =>
  ev({
    type: 'job.exec_result',
    hostId: 'd1',
    jobId: JOB,
    fireId,
    ok: true,
    exitCode: 0,
    stdout: '',
    stderr: '',
    ...over,
  });

const CONTINUE_CHAT = `jobchat-${JOB}`;
const chatOf = (r: { event?: unknown }): string => (r.event as { chatId: string }).chatId;
const localOf = (r: { event?: unknown }): string => (r.event as { localId: string }).localId;

class Rig {
  readonly trace: string[] = [];
  /** The chats the roster has: those a host has said it spawned. */
  readonly roster = new Set<string>();
  /** Chats whose host said it does not have them, as the server's chat state learns it. */
  private readonly lost = new Set<string>();
  readonly logs: JobLogs;
  readonly feed = new StatusFeed();
  link!: InProcessHostLink;
  disp!: JobDispatcher;
  private n = 0;
  private readonly ids = (): string => `id${++this.n}`;
  private readonly note = (kind: string, value: unknown): void => {
    this.trace.push(`${kind} ${JSON.stringify(value)}`);
  };

  constructor(
    readonly dir: string,
    private readonly base: Partial<DispatcherOptions> = {},
  ) {
    this.logs = new JobLogs(dir);
    const appendRun = this.logs.appendRun.bind(this.logs);
    this.logs.appendRun = (entry): void => {
      this.note('row', entry);
      appendRun(entry);
    };
    this.open();
  }

  private open(offline = false): void {
    const link = new InProcessHostLink();
    const send = link.send.bind(link);
    link.send = (surface, event): boolean => {
      this.note('frame', event);
      return send(surface, event);
    };
    if (offline) link.setStatus('offline');
    this.link = link;
    this.disp = new JobDispatcher({
      dataDir: this.dir,
      logs: this.logs,
      hostLink: link,
      logger: pino({ level: 'silent' }),
      timeZone: () => 'UTC',
      idGenerator: this.ids,
      autonomyPrompt: () => 'AUTONOMY',
      chatExists: (id) => this.roster.has(id) && !this.lost.has(id),
      chatStatus: this.feed,
      onLate: (info) => this.note('outage', info),
      onHostBack: (hostId) => this.note('host-back', hostId),
      ...this.base,
    });
  }

  /** A new server process over the same data directory. */
  restart(over: Partial<DispatcherOptions> = {}, offline = false): void {
    this.disp.close();
    this.trace.push('-- restart');
    Object.assign(this.base, over);
    this.open(offline);
  }

  async settle(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
    await this.disp.settled();
    await vi.advanceTimersByTimeAsync(0);
  }

  async emit(event: WireEvent): Promise<void> {
    if (event.type === 'chat.spawned') {
      this.roster.add(event.chatId);
      this.lost.delete(event.chatId);
    }
    if (event.type === 'chat.error' && event.error.code === 'chat_not_found') {
      this.lost.add(event.chatId);
    }
    this.feed.emit(event);
    await this.link.emit(event);
    await this.settle();
  }

  async advance(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    await this.settle();
  }

  async fire(j: Job, n: unknown = 1, trigger: 'cron' | 'manual' | 'webhook' = 'cron') {
    const result = await this.disp.dispatch(j, { payload: { n } }, trigger);
    await this.settle();
    this.note('result', { status: result.status, id: result.id });
    return result;
  }

  snapshot(): string[] {
    // A webhook fire's mark is random.
    return this.trace.map((line) => line.replace(/"mark":"[0-9a-f]{16}"/, '"mark":"MARK"'));
  }
}

describe('dispatcher characterisation', () => {
  let dir: string;
  let rig: Rig;
  const open = (base: Partial<DispatcherOptions> = {}): Rig => (rig = new Rig(dir, base));

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(MONDAY_NOON);
    dir = mkdtempSync(join(tmpdir(), 'patch-char-'));
  });
  afterEach(() => {
    rig?.disp.close();
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('delivery and outcomes', () => {
    it('a spawn is sent, then recorded ok when the host says it spawned', async () => {
      open();
      const r = await rig.fire(job());
      await rig.emit(spawned(chatOf(r)));
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a spawn the host refuses, by its chat id', async () => {
      open();
      const a = await rig.fire(job());
      await rig.emit(refused(chatOf(a)));
      await rig.emit(refused(chatOf(await rig.fire(job(), 2)), 'backend_unavailable'));
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a message into a chat is acked, then refused', async () => {
      open({ chatHost: () => 'd1' });
      const a = await rig.fire(messageJob());
      await rig.emit(ev({ type: 'chat.input_ack', chatId: 'chat-x', localId: localOf(a) }));
      const b = await rig.fire(messageJob(), 2);
      await rig.emit(refused('chat-x', 'chat_busy', localOf(b)));
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a continue spawns its chat once, then delivers into it', async () => {
      open();
      const a = await rig.fire(continueJob());
      await rig.fire(continueJob(), 2);
      await rig.emit(spawned(chatOf(a)));
      await rig.emit(ev({ type: 'chat.input_ack', chatId: chatOf(a), localId: localOf(a) }));
      await rig.fire(continueJob(), 3);
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a continue into a chat the mirror has, with a changed model', async () => {
      open({ chatExists: () => true, chatModel: () => 'old-model' });
      await rig.fire(
        continueJob({
          action: {
            type: 'continue',
            hostId: 'd1',
            folder: '/work',
            prompt: 'again',
            model: 'new-model',
          },
        }),
      );
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a continue refused for a missing session is not resent, a missing chat is a dispatch-error, and a chat the roster lost is spawned again', async () => {
      open();
      rig.roster.add(CONTINUE_CHAT);
      const a = await rig.fire(continueJob());
      await rig.emit(ev({ type: 'chat.input_ack', chatId: chatOf(a), localId: localOf(a) }));
      await rig.emit(refused(chatOf(a), 'claude_session_missing'));
      const b = await rig.fire(continueJob(), 2);
      await rig.emit(refused(chatOf(b), 'chat_not_found', localOf(b)));
      rig.roster.delete(CONTINUE_CHAT);
      await rig.fire(continueJob(), 3);
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a continue whose host lost a chat the roster still lists recovers on its next fire', async () => {
      open();
      rig.roster.add(CONTINUE_CHAT);
      const a = await rig.fire(continueJob());
      await rig.emit(refused(chatOf(a), 'chat_not_found', localOf(a)));
      const b = await rig.fire(continueJob(), 2);
      expect(b.event?.type).toBe('chat.spawn_request');
    });

    it('a webhook fire carries its request and the job autonomy, a skill-only job its payload', async () => {
      open();
      const hook = job({
        trigger: { type: 'webhook', address: 'a_test' },
        action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'p', startHidden: true },
      });
      await rig.fire(hook, 1, 'webhook');
      await rig.fire(
        job({ action: { type: 'spawn', hostId: 'd1', folder: '/work', skill: 'triage' } }),
        2,
      );
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a keyed continue that renders empty is refused without a fire', async () => {
      open();
      await rig.disp.dispatch(continueJob({}, '{{payload.who}}'), { payload: {} }, 'cron');
      expect(rig.snapshot()).toMatchSnapshot();
    });
  });

  describe('script actions', () => {
    it('a script is answered ok, announcing a chat, and another fails', async () => {
      open();
      const a = await rig.fire(scriptJob());
      await rig.emit(execResult(a.id, { stdout: 'did it\npatch:chat c-9\n', stderr: 'warn' }));
      const b = await rig.fire(scriptJob(), 2);
      await rig.emit(execResult(b.id, { ok: false, exitCode: 3, error: 'boom' }));
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a script nobody answers is a dispatch-error, and its late result is a late row', async () => {
      open();
      const a = await rig.fire(scriptJob());
      await rig.advance(61 * MINUTE);
      await rig.emit(execResult(a.id, { stdout: 'finally' }));
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a script result after a restart is recorded against its fire', async () => {
      open();
      const a = await rig.fire(scriptJob());
      rig.restart();
      await rig.emit(execResult(a.id, { stdout: 'after restart' }));
      await rig.emit(execResult(a.id, { stdout: 'again' }));
      expect(rig.snapshot()).toMatchSnapshot();
    });
  });

  describe('gates', () => {
    const gated = (): Job =>
      job({
        gate: { hostId: 'd1', folder: '/work', command: 'check.sh' },
        action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'found {{gate.stdout}}' },
      });

    it('a gate that passes hands its output to the action', async () => {
      open();
      const g = await rig.fire(gated());
      await rig.emit(execResult(g.id, { stdout: '3 photos\n', stderr: 'noise' }));
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a gate that holds, faults, says nothing, or cannot be asked writes a row and no fire', async () => {
      open();
      const a = await rig.fire(gated());
      await rig.emit(execResult(a.id, { exitCode: 1, ok: false, stdout: 'not today' }));
      const b = await rig.fire(gated(), 2);
      await rig.emit(execResult(b.id, { exitCode: 1, ok: false }));
      const c = await rig.fire(gated(), 3);
      await rig.emit(execResult(c.id, { exitCode: 2, ok: false, error: 'bad', stderr: 'trace' }));
      rig.link.setStatus('offline');
      await rig.fire(gated(), 4);
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a gate in flight when the server restarts is lost', async () => {
      open();
      const g = await rig.fire(gated());
      rig.restart();
      await rig.emit(execResult(g.id, { stdout: 'late' }));
      expect(rig.snapshot()).toMatchSnapshot();
    });
  });

  describe('run window', () => {
    const windowed = (): Job => job({ window: { start: '09:00', end: '10:00', timezone: 'UTC' } });
    const jobsOf = (...list: Job[]) => {
      const byId = new Map(list.map((j) => [j.id, j]));
      return {
        byId,
        get: (id: string) => byId.get(id),
        list: () => [...byId.values()],
        expireOneOff: () => null,
        disable: () => {
          throw new Error('not used');
        },
        onChange: () => () => undefined,
      } as unknown as Pick<
        JobsInterface,
        'get' | 'list' | 'expireOneOff' | 'onChange' | 'disable'
      > & {
        byId: Map<string, Job>;
      };
    };

    it('a fire outside the window is held, a manual one is not, and the window opening releases it', async () => {
      const jobs = jobsOf(windowed());
      open({ jobs });
      await rig.fire(windowed());
      await rig.fire(windowed(), 2, 'manual');
      expect(rig.disp.heldCount(JOB)).toBe(1);
      vi.setSystemTime(WINDOW_OPEN);
      await rig.advance(MINUTE);
      expect(rig.disp.heldCount(JOB)).toBe(0);
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a held fire whose job is gone is dropped, and one that survives a restart is released', async () => {
      const jobs = jobsOf(windowed(), job({ id: OTHER, window: windowed().window }));
      open({ jobs });
      await rig.fire(windowed());
      await rig.fire(job({ id: OTHER, window: windowed().window }), 2);
      jobs.byId.delete(JOB);
      rig.restart({ jobs });
      vi.setSystemTime(WINDOW_OPEN);
      await rig.advance(MINUTE);
      expect(rig.snapshot()).toMatchSnapshot();
    });
  });

  describe('concurrency', () => {
    const limited = (over: Partial<Job> = {}): Job => job({ concurrency: 1, ...over });

    it('fires beyond the limit queue, and a chat finishing releases the next in order', async () => {
      open();
      const a = await rig.fire(limited());
      await rig.fire(limited(), 2);
      await rig.fire(limited(), 3);
      await rig.emit(spawned(chatOf(a)));
      await rig.emit(state(chatOf(a), 'running'));
      await rig.emit(state(chatOf(a), 'idle'));
      expect(rig.disp.counts(JOB)).toEqual({ inFlight: 1, queued: 1 });
      expect(rig.disp.queue(JOB).queued).toHaveLength(1);
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a chat that holds on a rate limit keeps its slot, a refused fire gives its slot back', async () => {
      open();
      const a = await rig.fire(limited());
      await rig.fire(limited(), 2);
      await rig.emit(state(chatOf(a), 'running'));
      await rig.emit(
        ev({
          type: 'chat.state',
          chatId: chatOf(a),
          hostId: 'd1',
          chatStatus: {
            state: 'paused',
            since: 0,
            limit: { scope: 'unknown', message: '', next: 'resume_at_reset', resumeAt: 5 },
          },
        }),
      );
      await rig.emit(refused(chatOf(a)));
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a chat that never finishes loses its slot at the bound, and a job bound is honoured', async () => {
      open({ slotTimeoutMs: 60 * MINUTE });
      const a = await rig.fire(limited());
      await rig.fire(limited(), 2);
      await rig.emit(spawned(chatOf(a)));
      await rig.advance(61 * MINUTE);
      // The second, sent as the first's slot went and never confirmed, holds the slot to its own bound.
      await rig.advance(61 * MINUTE);
      const c = await rig.fire(limited({ timeoutMinutes: 5 }), 3);
      await rig.emit(spawned(chatOf(c)));
      await rig.advance(6 * MINUTE);
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a keyed queue limits each subject on its own', async () => {
      open();
      const keyed = job({ queueing: { mode: 'queue', key: '{{payload.n}}' } });
      const a = await rig.fire(keyed, 'a');
      await rig.fire(keyed, 'a');
      await rig.fire(keyed, 'b');
      await rig.emit(spawned(chatOf(a)));
      await rig.emit(state(chatOf(a), 'running'));
      await rig.emit(state(chatOf(a), 'idle'));
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a continue into its own running chat skips the queue, and removing the limit releases the queue', async () => {
      let change: (e: { type: 'updated'; job: Job }) => void = () => undefined;
      open({
        chatExists: () => true,
        jobs: {
          list: () => [],
          get: () => null,
          expireOneOff: () => null,
          disable: () => {
            throw new Error('not used');
          },
          onChange: (l) => ((change = l), () => undefined),
        },
      });
      await rig.fire(continueJob({ concurrency: 1 }));
      await rig.fire(continueJob({ concurrency: 1 }), 2);
      await rig.fire(job({ id: OTHER, concurrency: 1 }), 3);
      await rig.fire(job({ id: OTHER, concurrency: 1 }), 4);
      change({ type: 'updated', job: job({ id: OTHER }) });
      await rig.settle();
      await rig.fire(job({ id: OTHER }), 5);
      expect(rig.snapshot()).toMatchSnapshot();
    });
  });

  describe('append and shared chats', () => {
    it('an append job moves to the next generation after its count, and keeps it across a restart', async () => {
      open({ chatExists: () => true });
      const append = continueJob({ queueing: { mode: 'append', resetAfterMessages: 2 } });
      await rig.fire(append);
      await rig.fire(append, 2);
      await rig.fire(append, 3);
      rig.restart({ chatExists: () => true });
      await rig.fire(append, 4);
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('followActivity moves on once the chat has finished its turn', async () => {
      open({ chatExists: () => true });
      const append = continueJob({ queueing: { mode: 'append', followActivity: true } });
      await rig.fire(append);
      rig.feed.know(CONTINUE_CHAT, 'running');
      await rig.fire(append, 2);
      rig.feed.know(CONTINUE_CHAT, 'idle');
      await rig.advance(31_000);
      await rig.fire(append, 3);
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('shareKey joins the chat another job owns, and refuses when two tie', async () => {
      let owners = [OTHER];
      const own = ensureChatId(JOB, 'sub', 0);
      open({ chatExists: (id) => id !== own, jobs: ownersOf(() => owners) });
      const sharing = continueJob(
        {
          action: {
            type: 'continue',
            hostId: 'd1',
            folder: '/work',
            prompt: 'x',
            key: 'sub',
            shareKey: true,
          },
        },
        'sub',
      );
      const jobWith = (id: string): Job => ({ ...sharing, id });
      await rig.fire(jobWith(JOB));
      owners = [OTHER, 'j_00000000000000000000000014'];
      await rig.fire(jobWith(JOB), 2);
      expect(rig.snapshot()).toMatchSnapshot();
    });
  });

  describe('an away host', () => {
    it('buffers, drops the oldest past the cap, announces the outage once, labels what ran late', async () => {
      open({ pendingCapPerJob: 2 });
      rig.link.setStatus('offline');
      await rig.fire(job());
      await rig.fire(job(), 2);
      await rig.fire(job(), 3);
      await rig.fire(messageJob(), 4);
      await rig.advance(11 * MINUTE);
      await rig.advance(5 * MINUTE);
      rig.link.setStatus('online');
      await rig.settle();
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a backlog goes out a few at a time, each answer releasing the next', async () => {
      open();
      rig.link.setStatus('offline');
      for (let i = 1; i <= 5; i++) await rig.fire(job(), i);
      rig.link.setStatus('online');
      await rig.settle();
      const answered = new Set<string>();
      for (let round = 0; round < 5; round++) {
        const pending = rig.link.sent.flatMap((f) =>
          f.event.type === 'chat.spawn_request' &&
          f.event.chatId !== undefined &&
          !answered.has(f.event.chatId)
            ? [f.event.chatId]
            : [],
        );
        for (const chatId of pending) {
          answered.add(chatId);
          await rig.emit(spawned(chatId));
        }
      }
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('only the host that is back receives its own buffered fires', async () => {
      open();
      rig.link.setStatus('offline');
      await rig.fire(job());
      await rig.fire(
        job({ action: { type: 'spawn', hostId: 'd2', folder: '/w', prompt: 'p' } }),
        2,
      );
      rig.link.setStatus('online');
      await rig.settle();
      rig.link.addOnlineHost('d2');
      await rig.settle();
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a buffered fire over the limit moves into the queue when the host returns', async () => {
      open();
      await rig.fire(job({ concurrency: 1 }));
      rig.link.setStatus('offline');
      await rig.fire(job({ concurrency: 1 }), 2);
      rig.link.setStatus('online');
      await rig.settle();
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a fire the host never answers is sent again, then recorded as a dispatch-error', async () => {
      open();
      await rig.fire(job({ concurrency: 1 }));
      await rig.advance(21_000);
      await rig.advance(6_000);
      await rig.advance(21_000);
      await rig.advance(6_000);
      await rig.advance(21_000);
      await rig.advance(MINUTE);
      expect(rig.snapshot()).toMatchSnapshot();
    });
  });

  describe('a host that goes away before answering', () => {
    const errors = (): string[] => rig.trace.filter((t) => t.includes('"status":"dispatch-error"'));

    it('is not given up on: the no-answer window waits for the host and starts again when it is back', async () => {
      open();
      rig.link.addOnlineHost('d2');
      await rig.fire(job({ action: { type: 'spawn', hostId: 'd2', folder: '/w', prompt: 'p' } }));
      rig.link.dropOnlineHost('d2');
      await rig.advance(5 * MINUTE);
      expect(errors()).toEqual([]);
      rig.link.addOnlineHost('d2');
      await rig.advance(10_000);
      expect(errors()).toEqual([]);
      await rig.advance(20_000);
      expect(errors()).toHaveLength(1);
    });
  });

  describe('restarts', () => {
    it('a queued fire and a held slot survive, and a finished chat releases the queue', async () => {
      open();
      await rig.fire(job({ concurrency: 1 }));
      await rig.fire(job({ concurrency: 1 }), 2);
      const finished = rig.link.sent.find((s) => s.event.type === 'chat.spawn_request')?.event;
      const chatId = (finished as { chatId: string }).chatId;
      rig.feed.know(chatId, 'idle');
      rig.restart();
      rig.feed.sync('d1');
      await rig.settle();
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a slot whose chat the server cannot vouch for is kept, and a working one too', async () => {
      open();
      await rig.fire(job({ concurrency: 1 }));
      await rig.fire(job({ concurrency: 1 }), 2);
      const chatId = chatOf(rig.link.sent.find((s) => s.event.type === 'chat.spawn_request')!);
      rig.restart();
      rig.feed.sync('d1');
      await rig.settle();
      rig.feed.know(chatId, 'running');
      rig.restart();
      rig.feed.sync('d1');
      await rig.settle();
      expect(rig.disp.counts(JOB)).toEqual({ inFlight: 1, queued: 1 });
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('buffered fires and an announced outage survive, and the outage is not announced twice', async () => {
      open();
      rig.link.setStatus('offline');
      await rig.fire(job());
      await rig.advance(11 * MINUTE);
      rig.restart({}, true);
      await rig.advance(2 * MINUTE);
      rig.link.setStatus('online');
      await rig.settle();
      await rig.advance(2 * MINUTE);
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('a restart with the host already online flushes what was buffered', async () => {
      open();
      rig.link.setStatus('offline');
      await rig.fire(job());
      rig.restart();
      await rig.settle();
      expect(rig.snapshot()).toMatchSnapshot();
    });
  });

  describe('chat failures after the fact', () => {
    it('a chat that fails after landing is written against the job that holds its slot', async () => {
      open();
      const a = await rig.fire(job({ concurrency: 1 }));
      await rig.emit(spawned(chatOf(a)));
      await rig.emit(refused(chatOf(a), 'provider_down'));
      expect(rig.snapshot()).toMatchSnapshot();
    });

    it('with no slot it is attributed through the job the chat was spawned for, with no trigger it cannot know', async () => {
      const owner = job();
      open({
        jobs: {
          list: () => [owner],
          get: (id) => (id === owner.id ? owner : null),
          expireOneOff: () => null,
          disable: () => {
            throw new Error('not used');
          },
          onChange: () => () => undefined,
        },
      });
      const a = await rig.fire(job(), 1, 'cron');
      await rig.emit(spawned(chatOf(a)));
      await rig.emit(refused(chatOf(a), 'provider_down'));
      await rig.emit(refused('someone-elses-chat', 'provider_down'));
      expect(rig.snapshot()).toMatchSnapshot();
    });
  });

  describe('follows and one-off jobs', () => {
    it('a settled run fires its followers by outcome, and a one-off retires on its first ok', async () => {
      const lead = job({ oneOff: true });
      const okOnly = job({ id: OTHER, trigger: { type: 'follows', jobId: JOB } });
      const anyOutcome = job({
        id: 'j_00000000000000000000000014',
        trigger: { type: 'follows', jobId: JOB, on: 'any' },
      });
      const retired: string[] = [];
      const jobs = {
        get: (id: string) => [lead, okOnly, anyOutcome].find((j) => j.id === id),
        list: () => [lead, okOnly, anyOutcome],
        onChange: () => () => undefined,
        expireOneOff: (id: string) => {
          retired.push(id);
          return null;
        },
      };
      open({
        jobs: jobs as unknown as Pick<
          JobsInterface,
          'get' | 'list' | 'expireOneOff' | 'onChange' | 'disable'
        >,
      });
      const a = await rig.fire(lead);
      await rig.emit(refused(chatOf(a)));
      const b = await rig.fire(lead, 2);
      await rig.emit(spawned(chatOf(b)));
      rig.trace.push(`retired ${JSON.stringify(retired)}`);
      expect(rig.snapshot()).toMatchSnapshot();
    });
  });
});

/** Jobs that each keep a `continue` chat for the subject, standing for the owners a `shareKey` fire may join. */
function ownersOf(owners: () => string[]): NonNullable<DispatcherOptions['jobs']> {
  const list = (): Job[] => owners().map((id) => ({ ...continueJob(), id }) as Job);
  return {
    list,
    get: (id) => list().find((j) => j.id === id) ?? null,
    expireOneOff: () => null,
    disable: () => {
      throw new Error('not used');
    },
    onChange: () => () => undefined,
  };
}
