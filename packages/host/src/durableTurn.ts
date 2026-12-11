// Turns that outlive the host (spec/02 § Turns outlive the host).
//
// Every Claude turn runs under its own detached runner (`turnRunner.ts`) rather
// than as a child of the host. This module is the host's half: it starts the
// runner, and hands the Agent SDK a `SpawnedProcess` that writes to the runner's
// socket and reads what claude said from the runner's `out.jsonl` instead of
// over pipes the host owns. To the SDK nothing has changed — it writes
// stream-json to stdin and reads it from stdout.
//
// When the host restarts mid-turn, the next host builds the SAME `query()` for
// the chat (same options, same callbacks) and this module REATTACHES it to the
// runner instead of spawning a new claude:
//
//   - the SDK's `initialize` request is not forwarded (claude was initialised
//     by the first host and would refuse a second); the original answer, kept
//     in `out.jsonl`, is handed back under the new request id;
//   - the prompt the SDK writes is dropped — claude already has it;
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
import { closeSync, existsSync, openSync, readFileSync, readSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import { linkUserConfigIntoChatDir } from './claudeSpawn.js';
import {
  hasDurableTurn,
  isDetachingDurableTurns,
  registerLiveTurn,
  unregisterLiveTurn,
} from './liveTurns.js';
import { RunnerLink } from './turnRunnerLink.js';
import { RUNNER_EXIT, RUNNER_IN, RUNNER_INFO, RUNNER_OUT, type RunnerExit } from './turnRunner.js';
import {
  inspectTurn,
  inspectTurnDir,
  keepRunnerLog,
  readJson,
  RUNNER_LOG,
  retireTurn,
  runnerLogTail,
  turnDirFor,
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
 * `localId`, or undefined. This is the only place that decides which turn
 * directory belongs to which owed turn: the id alone. A turn this process is
 * itself running is not a survivor of anything.
 */
export function survivingTurn(
  config: DurableTurnConfig,
  chatId: string,
  localId: string,
): TurnOnDisk | undefined {
  if (hasDurableTurn(chatId)) return undefined;
  const disk = inspectTurn(config, chatId);
  return disk !== undefined && disk.state !== 'lost' && disk.localId === localId ? disk : undefined;
}

/**
 * The host has recorded the end of the turn it sent under `localId`: its directory,
 * kept until now, goes. A turn this process still runs, or another turn's directory,
 * is left alone.
 */
export function removeFinishedTurn(
  config: DurableTurnConfig,
  chatId: string,
  localId: string | undefined,
): void {
  if (localId === undefined || hasDurableTurn(chatId)) return;
  if (inspectTurn(config, chatId)?.localId !== localId) return;
  rmSync(turnDirFor(config, chatId), { recursive: true, force: true });
}

// ---- One turn ----------------------------------------------------------------

/** What `oneShotRun` should do with a message from the stream. */
export interface MessagePlan {
  /** The line's end offset, or undefined for a message that carried none. */
  offset: number | undefined;
  /** Envelopes to skip because the previous host handled them; -1 = all. */
  skip: number;
}

export class DurableTurn {
  readonly chatId: string;
  readonly dir: string;
  readonly link: RunnerLink;
  private proc: RunnerProcess | undefined;
  private readonly skipUntil: Consumed | null;

  constructor(private readonly req: DurableTurnRequest) {
    this.chatId = req.chatId;
    this.link = new RunnerLink(req);
    this.dir = this.link.dir;
    this.skipUntil = req.attach ? (req.attach.consumed ?? null) : null;
  }

  /**
   * The turn's stream closed with no result from claude: keep the runner log
   * (with claude's stderr) in turn-failures, since the turn directory is
   * removed when the turn ends, and say how claude went. An exit the runner
   * never recorded is neither a code nor a signal.
   */
  endedWithoutResult(): RunnerExit {
    keepRunnerLog(this.dir, 'stopped');
    const exit = readJson<RunnerExit>(join(this.dir, RUNNER_EXIT)) ?? { code: null, signal: null };
    this.warn({ ...exit }, 'claude ended without a result');
    return exit;
  }

  /** Log a warning about this turn to the host log. */
  warn(fields: Record<string, unknown>, msg: string): void {
    this.req.log.warn({ chatId: this.chatId, ...fields }, msg);
  }

  /** Whether the caller sends its first prompt again on reattaching, so the copy claude already has is dropped. */
  get resendsPrompt(): boolean {
    return this.req.attach?.resendsPrompt === true;
  }

  /** Bytes of agent output on disk for this process. */
  outputBytes(): number {
    return statSync(join(this.dir, RUNNER_OUT)).size;
  }

  /** What the runner recorded of claude's exit, once it has exited. */
  exitOf(): RunnerExit | undefined {
    return readJson<RunnerExit>(join(this.dir, RUNNER_EXIT));
  }

  /** The host has settled everything read so far. */
  noteSettled(): void {
    this.link.noteSettled(this.link.readOffset);
  }

  /** claude's pid, once the runner has started it. */
  claudePid(): number | undefined {
    return (
      readJson<{ claudePid?: number | null }>(join(this.dir, RUNNER_INFO))?.claudePid ?? undefined
    );
  }

  get runnerUp(): boolean {
    return this.proc !== undefined && !this.proc.finished;
  }

  /** Wait for an ended turn's runner to go before starting over its directory (see `RunnerLink`). */
  awaitPreviousRunnerGone(timeoutMs?: number): Promise<void> {
    return this.link.awaitPreviousRunnerGone(timeoutMs);
  }

  /** The SDK's `spawnClaudeCodeProcess`. */
  spawn = (opts: SpawnOptions): SpawnedProcess => {
    linkUserConfigIntoChatDir(opts.env);
    registerLiveTurn(this);
    const proc = this.req.attach ? this.reattach() : this.start(opts);
    this.proc = proc;
    const onAbort = (): void => {
      proc.kill('SIGTERM');
    };
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener('abort', onAbort, { once: true });
    proc.once('exit', () => opts.signal.removeEventListener('abort', onAbort));
    return proc;
  };

  private start(opts: SpawnOptions): RunnerProcess {
    const proc = new RunnerProcess(this, 'fresh');
    const child = this.link.launch({
      spec: { command: opts.command, args: opts.args, cwd: opts.cwd, env: opts.env },
      onFail: (message) => proc.fail(new Error(message)),
    });
    child.on('exit', (code, signal) => {
      // Once connected, the runner's own nudges and exit file report how it
      // went. One that is gone before the host reached it, leaving no exit
      // file, never started claude. A directory that is gone was retired on
      // purpose.
      if (proc.finished || this.link.connected || isDetachingDurableTurns()) return;
      if (!existsSync(this.dir)) proc.finish(code, signal);
      else if (!existsSync(join(this.dir, RUNNER_EXIT)))
        proc.fail(
          new Error(
            `the turn runner exited (${code ?? signal}) without reporting claude's exit${runnerLogTail(join(this.dir, RUNNER_LOG))}`,
          ),
        );
    });
    proc.follow(false);
    return proc;
  }

  private reattach(): RunnerProcess {
    const disk = this.link.attachable('durable turn');
    const proc = new RunnerProcess(this, 'attach', readAttachState(this.dir));
    this.req.log.info(
      { chatId: this.chatId, state: disk.state, consumed: this.link.consumed },
      'durable turn: reattaching to a turn the previous host started',
    );
    return proc;
  }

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

  /** Record that `envelopes` of the message ending at `offset` were handled (-1 = all). */
  noteConsumed(offset: number, envelopes: number, persist: boolean): void {
    this.link.noteConsumed(offset, envelopes, persist);
  }

  persistConsumed(): void {
    this.link.persistConsumed();
  }

  detach(): void {
    this.link.detach();
  }

  /**
   * The run is over. A turn that finished normally leaves its directory for the host
   * to remove once it has recorded the turn's end (`removeFinishedTurn`), so a host
   * killed between the two finds the runner's record, not nothing. One this process
   * is letting go of stays for the next host. A run that ended with claude still
   * going (the SDK gave up on it) ends claude too, so nothing is left behind.
   */
  release(): void {
    if (isDetachingDurableTurns()) return;
    unregisterLiveTurn(this);
    const proc = this.proc;
    if (!proc) {
      this.removeDirIfOwned();
      return;
    }
    if (proc.exited) {
      if (proc.failure) this.removeDirIfOwned();
      return;
    }
    proc.kill('SIGKILL');
    const timer = setTimeout(() => {
      if (!this.link.ownsDir()) return;
      this.req.log.warn({ chatId: this.chatId }, 'durable turn: runner did not exit; retiring it');
      keepRunnerLog(this.dir, 'unresponsive');
      retireTurn(this.dir);
    }, 5000);
    timer.unref();
    proc.once('exit', () => {
      clearTimeout(timer);
      this.removeDirIfOwned();
    });
  }

  private removeDirIfOwned(): void {
    if (!this.link.ownsDir()) return;
    if (this.proc?.failure) keepRunnerLog(this.dir, 'failed');
    rmSync(this.dir, { recursive: true, force: true });
  }

  get isDetaching(): boolean {
    return isDetachingDurableTurns();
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
  /**
   * The first host got a turn's prompt to claude (a host killed before that left claude
   * waiting for it). `unknown` when the runner kept no record: nothing then proves it was not.
   */
  promptSent: boolean | 'unknown';
}

function parseLine(line: string): Record<string, unknown> | undefined {
  try {
    const v = JSON.parse(line) as unknown;
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Read what was said TO claude: its initialisation, and every answer it was given. */
export function readAttachState(dir: string): AttachState {
  const path = join(dir, RUNNER_IN);
  const state: AttachState = {
    initRequestId: undefined,
    initHooks: null,
    answered: new Set(),
    promptSent: 'unknown',
  };
  if (!existsSync(path)) return state;
  state.promptSent = false;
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
    } else if (m['type'] === 'user') {
      state.promptSent = true;
    }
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

/** Tag a stream-json line with its end offset, for `DurableTurn.plan`. */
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
  exited = false;
  private inBuf = '';
  // Reattach only.
  private hookMap = new Map<string, string>();
  private readonly issued = new Set<string>();
  private initRequestId: string | undefined;
  private initAnswered = false;
  private promptDropped = false;

  constructor(
    private readonly turn: DurableTurn,
    private readonly mode: 'fresh' | 'attach',
    private readonly attach?: AttachState,
  ) {
    super();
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
        this.frame({ t: 'end' });
        cb();
      },
    });
  }

  /** Read what claude has said, and is still saying, from the runner's `out.jsonl`. */
  follow(runnerFinished: boolean): void {
    this.turn.link.follow(
      {
        line: (line, end) => this.onOutput(line, end),
        ended: (exit) => this.finish(exit?.code ?? null, exit?.signal ?? null),
        // A turn directory that is gone was retired on purpose: a kill, not a
        // runner that could not be reached.
        retired: () => this.finish(null, 'SIGTERM'),
        unreachable: (message) => this.fail(new Error(message)),
      },
      runnerFinished,
    );
  }

  private frame(f: unknown): void {
    if (this.finished) return;
    this.turn.link.send(f);
  }

  // ---- stdin: what the SDK says to claude ----

  private onInput(line: string): void {
    if (this.mode === 'fresh') {
      this.frame({ t: 'in', line });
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
        this.hookMap = mapHookIds(this.attach?.initHooks ?? null, r.request.hooks ?? null);
        if (this.turn.link.readOffset > 0) {
          const stored = readInitializeResponse(this.turn.dir);
          if (stored === undefined)
            throw new Error(`durable turn: ${this.turn.dir} holds no answer to its initialize`);
          this.answerInitialize(stored);
        }
        this.follow(inspectTurnDir(this.turn.dir)?.state !== 'live');
        return;
      }
      this.issued.add(r.request_id);
    } else if (
      m?.['type'] === 'user' &&
      !this.promptDropped &&
      this.turn.resendsPrompt &&
      this.attach?.promptSent === true
    ) {
      // claude has had this prompt since the first host sent it.
      this.promptDropped = true;
      return;
    } else if (m?.['type'] === 'control_response') {
      const id = (m as unknown as ControlResponseLine).response?.request_id;
      if (typeof id === 'string') this.attach?.answered.add(id);
    }
    this.frame({ t: 'in', line });
  }

  // ---- stdout: what claude says ----

  private answerInitialize(stored: ControlResponseLine): void {
    this.initAnswered = true;
    this.stdout.push(
      `${JSON.stringify({ ...stored, response: { ...stored.response, request_id: this.initRequestId } })}\n`,
    );
  }

  private onOutput(line: string, end: number): void {
    if (this.mode === 'attach') {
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
        if (this.attach?.answered.has(r.request_id)) return;
        if (r.request?.subtype === 'hook_callback' && r.request.callback_id !== undefined) {
          const to = this.hookMap.get(r.request.callback_id);
          if (to === undefined) {
            this.turn.logger.warn(
              { chatId: this.turn.chatId, callbackId: r.request.callback_id },
              'durable turn: a hook the previous host registered has no counterpart here; answering it as a no-op',
            );
            this.frame({
              t: 'in',
              line: JSON.stringify({
                type: 'control_response',
                response: { subtype: 'success', request_id: r.request_id, response: {} },
              }),
            });
            this.attach?.answered.add(r.request_id);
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
    if (this.turn.isDetaching || this.turn.link.detached || this.finished) return false;
    this.killed = true;
    this.frame({ t: 'kill', signal });
    return true;
  }

  finish(code: number | null, signal: string | null): void {
    if (this.finished) return;
    this.finished = true;
    this.exited = true;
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
    this.turn.link.stop();
    this.turn.logger.error({ chatId: this.turn.chatId, err: err.message }, 'durable turn failed');
    // The SDK listens for this from the moment it spawns; after it has let go
    // there is no one to tell but the log.
    if (this.listenerCount('error') > 0) this.emit('error', err);
    this.stdout.push(null);
  }
}
