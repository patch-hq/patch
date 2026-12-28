// Turns that outlive the host (spec/02 § Turns outlive the host).
//
// A Claude chat session runs under a detached runner (`turnRunner.ts`) rather
// than as a child of the host. This module is the host's half: it starts the
// runner, and hands the Agent SDK a `SpawnedProcess` that writes to the runner's
// socket and reads what claude said from the runner's `out.jsonl` instead of
// over pipes the host owns. To the SDK nothing has changed — it writes
// stream-json to stdin and reads it from stdout.
//
// When the host restarts mid-session, the next host builds the SAME `query()` for
// the chat (same options, same callbacks) and this module REATTACHES it to the
// runner instead of spawning a new claude:
//
//   - the SDK's `initialize` request is not forwarded (claude was initialised
//     by the first host and would refuse a second); the original answer, kept
//     in `out.jsonl`, is handed back under the new request id;
//   - a claude the previous host went before initialising is initialised now, and
//     `in.jsonl` says which messages it was given, so the rest are given to it;
//   - everything claude has said is read again from the start of `out.jsonl`,
//     so the SDK and `oneShotRun` rebuild their per-turn state (tool names,
//     limit events), and `oneShotRun` skips the envelopes the previous host had already
//     handled (`consumed.json`, written as each one is handled);
//   - a control request claude made that the previous host never answered —
//     a permission prompt, a hook — is delivered again, so the new host asks
//     it again; one it did answer (`in.jsonl` holds the answer) is not.
//
// Nothing here waits for an idle host: the point is that a restart can
// happen at any moment.

import { EventEmitter } from 'node:events';
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import { linkUserConfigIntoChatDir } from './claudeSpawn.js';
import { isDetachingDurableTurns } from './liveTurns.js';
import { SessionRunner, type SessionRunnerHandlers } from './providers/sessionRunner.js';
import { RUNNER_IN, RUNNER_OUT, type RunnerExit } from './turnRunner.js';
import {
  inspectTurn,
  type Consumed,
  type DurableTurnConfig,
  type DurableTurnRequest,
  type DurableTurnLog,
  type TurnOnDisk,
} from './turnDir.js';

export * from './turnDir.js';
export * from './liveTurns.js';
export * from './turnRunnerLink.js';

/** The field each replayed/live line carries to `oneShotRun`, then loses. */
export const OFFSET_FIELD = '__patchOffset';

/**
 * The turn on disk for `chatId` that a restarted host carries on as turn
 * `localId`, or undefined: the id alone decides which directory is whose.
 */
export function survivingTurn(
  config: DurableTurnConfig,
  chatId: string,
  localId: string,
  dirName?: string,
): TurnOnDisk | undefined {
  const disk = inspectTurn(config, chatId, dirName);
  return disk !== undefined && disk.state !== 'lost' && disk.localId === localId ? disk : undefined;
}

// ---- One turn ----------------------------------------------------------------

/** What `oneShotRun` should do with a message from the stream. */
export interface MessagePlan {
  /** The line's end offset, or undefined for a message that carried none. */
  offset: number | undefined;
  /** Envelopes to skip because the previous host handled them; -1 = all. */
  skip: number;
}

export class ClaudeRunner {
  readonly chatId: string;
  readonly dir: string;
  readonly runner: SessionRunner;
  private readonly skipUntil: Consumed | null;
  /** What an earlier host said to claude, on a reattach. */
  readonly said: AttachState | undefined;

  constructor(private readonly req: DurableTurnRequest) {
    this.chatId = req.chatId;
    this.runner = new SessionRunner(req, 'claude');
    this.dir = this.runner.dir;
    this.said = req.attach ? readAttachState(this.dir) : undefined;
    this.skipUntil = req.attach ? (req.attach.consumed ?? null) : null;
  }

  private readonly files: Record<string, string> = {};

  /**
   * A private file the agent is started with: written into the runner's
   * directory when the runner is, and removed with it. A reattach starts no
   * agent, so writes nothing.
   */
  keep(name: string, content: string): string {
    this.files[name] = content;
    return join(this.dir, name);
  }

  /** Bytes of agent output on disk for this process. */
  outputBytes(): number {
    return this.runner.outputBytes();
  }

  /** What the runner recorded of claude's exit, once it has exited. */
  exitOf(): RunnerExit | undefined {
    return this.runner.exitOf();
  }

  /** The host has settled everything read so far. */
  noteSettled(): void {
    this.runner.noteSettled();
  }

  /** The SDK's `spawnClaudeCodeProcess`. */
  spawn = (opts: SpawnOptions): SpawnedProcess => {
    linkUserConfigIntoChatDir(opts.env);
    const proc = new RunnerProcess(this);
    if (this.req.attach) this.runner.attach(proc.handlers());
    else
      this.runner.start(
        { command: opts.command, args: opts.args, cwd: opts.cwd, env: opts.env },
        proc.handlers(),
        this.files,
      );
    const onAbort = (): void => {
      proc.kill('SIGTERM');
    };
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener('abort', onAbort, { once: true });
    proc.once('exit', () => opts.signal.removeEventListener('abort', onAbort));
    return proc;
  };

  /** Read and strip a message's offset, and say how much of it to skip. */
  plan(msg: unknown): MessagePlan {
    if (typeof msg !== 'object' || msg === null) return { offset: undefined, skip: 0 };
    const m = msg as Record<string, unknown>;
    const offset = typeof m[OFFSET_FIELD] === 'number' ? (m[OFFSET_FIELD] as number) : undefined;
    delete m[OFFSET_FIELD];
    const until = this.skipUntil;
    if (offset === undefined || until === null) return { offset, skip: 0 };
    if (offset < until.offset) return { offset, skip: -1 };
    if (offset === until.offset) return { offset, skip: until.envelopes };
    return { offset, skip: 0 };
  }

  /** Record that everything up to `offset` was handled. */
  noteConsumed(offset: number, persist: boolean): void {
    this.runner.noteConsumed(offset, persist);
  }

  /** Resolves once claude, its runner and their directory are gone. */
  untilGone(): Promise<void> {
    return this.runner.untilGone();
  }

  /** The last of what the agent wrote to stderr: why it died, when it left no exit code. */
  stderrTail(): string {
    return this.runner.stderrTail();
  }

  /** The query is over: end claude and its runner if the SDK let go while they were still going. */
  release(): void {
    if (!isDetachingDurableTurns()) this.runner.close();
  }

  get logger(): DurableTurnLog {
    return this.req.log;
  }
}

// ---- Reattach bookkeeping ------------------------------------------------------

interface ControlRequestLine {
  type: 'control_request';
  request_id: string;
  request: { subtype: string; callback_id?: string; hooks?: HookConfig };
}
interface ControlResponseLine {
  type: 'control_response';
  response: { request_id: string; [k: string]: unknown };
}
type HookConfig = Record<string, Array<{ matcher?: unknown; hookCallbackIds: string[] }>> | null;

export interface AttachState {
  /** The first host's `initialize` request id, and the hooks it registered. */
  initRequestId: string | undefined;
  initHooks: HookConfig;
  /** Control requests from claude that a host has already answered. */
  answered: Set<string>;
  /** The messages claude was given. */
  given: Set<string>;
}

function parseLine(line: string): Record<string, unknown> | undefined {
  try {
    const v = JSON.parse(line) as unknown;
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Read what was said TO claude: its initialisation, its messages, and every answer it was given. */
export function readAttachState(dir: string): AttachState {
  const path = join(dir, RUNNER_IN);
  const state: AttachState = {
    initRequestId: undefined,
    initHooks: null,
    answered: new Set(),
    given: new Set(),
  };
  if (!existsSync(path)) return state;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.length === 0) continue;
    const m = parseLine(line);
    if (!m) continue;
    if (m['type'] === 'control_request') {
      const r = m as unknown as ControlRequestLine;
      if (r.request?.subtype === 'initialize' && state.initRequestId === undefined) {
        state.initRequestId = r.request_id;
        state.initHooks = r.request.hooks ?? null;
      }
    } else if (m['type'] === 'control_response') {
      const id = (m as unknown as ControlResponseLine).response?.request_id;
      if (typeof id === 'string') state.answered.add(id);
    } else if (m['type'] === 'user' && typeof m['uuid'] === 'string') state.given.add(m['uuid']);
  }
  return state;
}

/** claude answers `initialize` before anything else, so it is within this much of the start of its output. */
const INIT_RESPONSE_SEARCH_BYTES = 8 * 1024 * 1024;

/**
 * The answer claude gave to `initialize`: the first control response it wrote,
 * within the head of its output; undefined when it never answered.
 */
export function readInitializeResponse(dir: string): ControlResponseLine | undefined {
  const fd = openSync(join(dir, RUNNER_OUT), 'r');
  let head: string;
  try {
    const buf = Buffer.allocUnsafe(INIT_RESPONSE_SEARCH_BYTES);
    head = buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString('utf8');
  } finally {
    closeSync(fd);
  }
  for (const line of head.split('\n')) {
    if (!line.includes('"control_response"')) continue;
    const m = parseLine(line) as unknown as ControlResponseLine | undefined;
    if (m?.type === 'control_response') return m;
  }
  return undefined;
}

/**
 * Map the first host's hook callback ids onto the new host's, position by
 * position within each event. The SDK numbers them `hook_0`, `hook_1`, … in
 * registration order, so for an unchanged configuration this is the identity;
 * after an update that changed the hooks, a callback with no counterpart maps
 * to nothing and is answered as a no-op (see RunnerProcess).
 */
export function mapHookIds(oldHooks: HookConfig, newHooks: HookConfig): Map<string, string> {
  const map = new Map<string, string>();
  for (const [event, oldMatchers] of Object.entries(oldHooks ?? {})) {
    const newMatchers = newHooks?.[event] ?? [];
    oldMatchers.forEach((m, i) => {
      m.hookCallbackIds.forEach((id, j) => {
        const to = newMatchers[i]?.hookCallbackIds[j];
        if (to !== undefined) map.set(id, to);
      });
    });
  }
  return map;
}

/** Tag a stream-json line with its end offset, for `ClaudeRunner.plan`. */
export function tagLine(line: string, end: number): string {
  if (!line.startsWith('{') || /^\{\s*\}$/.test(line)) return line;
  return `{"${OFFSET_FIELD}":${end},${line.slice(1)}`;
}

// ---- The SDK-facing process --------------------------------------------------

class RunnerProcess extends EventEmitter implements SpawnedProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  killed = false;
  exitCode: number | null = null;
  exitSignal: string | null = null;
  finished = false;
  private inBuf = '';
  // Reattach only.
  private hookMap = new Map<string, string>();
  private readonly issued = new Set<string>();
  private initRequestId: string | undefined;
  private initAnswered = false;
  /** On reattach what the runner says waits here until the SDK has sent its `initialize`. */
  private held: Array<() => void> | undefined;
  /** Set when claude is already initialised; one whose host went before that is spoken to as if just started. */
  private readonly attach: AttachState | undefined;

  constructor(private readonly turn: ClaudeRunner) {
    super();
    if (turn.said?.initRequestId !== undefined) {
      this.held = [];
      this.attach = turn.said;
    }
    this.stdout = new Readable({ read() {} });
    this.stdin = new Writable({
      write: (chunk: Buffer | string, _enc, cb) => {
        this.inBuf += chunk.toString();
        let nl = this.inBuf.indexOf('\n');
        while (nl !== -1) {
          const line = this.inBuf.slice(0, nl);
          this.inBuf = this.inBuf.slice(nl + 1);
          nl = this.inBuf.indexOf('\n');
          if (line.length > 0) this.onInput(line);
        }
        cb();
      },
      final: (cb) => {
        if (!this.finished) this.turn.runner.endInput();
        cb();
      },
    });
  }

  /** What the runner tells this process; on reattach it is held until the SDK has initialised. */
  handlers(): SessionRunnerHandlers {
    const when = (act: () => void): void => {
      if (this.held) this.held.push(act);
      else act();
    };
    return {
      line: (line, end) => when(() => this.onOutput(line, end)),
      gone: (exit, fault) =>
        when(() =>
          fault !== undefined
            ? this.fail(new Error(fault))
            : this.finish(exit?.code ?? null, exit?.signal ?? null),
        ),
    };
  }

  // ---- stdin: what the SDK says to claude ----

  private onInput(line: string): void {
    if (this.attach === undefined) {
      this.send(line);
      return;
    }
    const m = parseLine(line);
    if (m?.['type'] === 'control_request') {
      const r = m as unknown as ControlRequestLine;
      if (r.request?.subtype === 'initialize' && this.initRequestId === undefined) {
        // claude is already initialised: its first answer is replayed instead. Read from the
        // start, the stream carries it; read from where the previous host settled, it is
        // fetched from the head of the output, where it must already be.
        this.initRequestId = r.request_id;
        this.hookMap = mapHookIds(this.attach.initHooks, r.request.hooks ?? null);
        if (this.turn.runner.resumedFrom > 0) {
          const stored = readInitializeResponse(this.turn.dir);
          if (stored === undefined)
            throw new Error(`durable turn: ${this.turn.dir} holds no answer to its initialize`);
          this.answerInitialize(stored);
        }
        const held = this.held ?? [];
        this.held = undefined;
        for (const act of held) act();
        return;
      }
      this.issued.add(r.request_id);
    } else if (m?.['type'] === 'control_response') {
      const id = (m as unknown as ControlResponseLine).response?.request_id;
      if (typeof id === 'string') this.attach.answered.add(id);
    }
    this.send(line);
  }

  private send(line: string): void {
    // The runner can be over a moment before this process says so; what the SDK writes then has no one to read it.
    if (!this.finished && this.turn.runner.runnerUp) this.turn.runner.write(line);
  }

  // ---- stdout: what claude says ----

  private answerInitialize(stored: ControlResponseLine): void {
    this.initAnswered = true;
    this.stdout.push(
      `${JSON.stringify({ ...stored, response: { ...stored.response, request_id: this.initRequestId } })}\n`,
    );
  }

  private onOutput(line: string, end: number): void {
    if (this.attach !== undefined) {
      const m = parseLine(line);
      if (m?.['type'] === 'control_response') {
        const resp = (m as unknown as ControlResponseLine).response;
        if (this.initRequestId !== undefined && !this.initAnswered) {
          // The first answer claude ever gave was to `initialize`.
          this.answerInitialize(m as unknown as ControlResponseLine);
        } else if (resp && this.issued.has(resp.request_id)) {
          this.push(line, end);
        }
        // Any other answer was to a request the previous host made; nothing
        // here is waiting for it.
        return;
      }
      if (m?.['type'] === 'control_request') {
        const r = m as unknown as ControlRequestLine;
        if (this.attach.answered.has(r.request_id)) return;
        if (r.request?.subtype === 'hook_callback' && r.request.callback_id !== undefined) {
          const to = this.hookMap.get(r.request.callback_id);
          if (to === undefined) {
            this.turn.logger.warn(
              { chatId: this.turn.chatId, callbackId: r.request.callback_id },
              'durable turn: a hook the previous host registered has no counterpart here; answering it as a no-op',
            );
            this.send(
              JSON.stringify({
                type: 'control_response',
                response: { subtype: 'success', request_id: r.request_id, response: {} },
              }),
            );
            this.attach.answered.add(r.request_id);
            return;
          }
          this.push(JSON.stringify({ ...r, request: { ...r.request, callback_id: to } }), end);
          return;
        }
      }
    }
    this.push(line, end);
  }

  private push(line: string, end: number): void {
    this.stdout.push(`${tagLine(line, end)}\n`);
  }

  // ---- lifecycle ----

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    // Going down with the host is exactly what a runner exists not to do.
    if (this.turn.runner.letGo || this.finished) return false;
    this.killed = true;
    this.turn.runner.kill(signal);
    return true;
  }

  finish(code: number | null, signal: string | null): void {
    if (this.finished) return;
    this.finished = true;
    // Ended before `exitCode` is set: the SDK drops a late write to an ended
    // stdin quietly, and throws "Cannot write to terminated process" otherwise.
    this.stdin.on('error', () => undefined);
    this.stdin.end();
    this.exitCode = code;
    this.exitSignal = signal;
    this.stdout.push(null);
    setImmediate(() => this.emit('exit', code, signal));
  }

  failure: string | undefined;

  fail(err: Error): void {
    if (this.finished) return;
    this.finished = true;
    this.stdin.on('error', () => undefined);
    this.stdin.end();
    this.failure = err.message;
    this.turn.logger.error({ chatId: this.turn.chatId, err: err.message }, 'durable turn failed');
    // The SDK listens for this from the moment it spawns; after it has let go
    // there is no one to tell but the log.
    if (this.listenerCount('error') > 0) this.emit('error', err);
    this.stdout.push(null);
  }
}
