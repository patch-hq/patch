// A chat's Codex process outlives the host (spec/02 § Chat sessions).
//
// A chat runs one `codex app-server` for as long as its session does
// (`CodexAccounts.processClient`). It runs under the same detached runner a
// Claude process has (`turnRunner.ts`): the runner owns app-server's stdio and
// keeps everything said to and by it on disk, under `<patchHome>/turns/<chatId>/`,
// and the host talks to the runner over its socket (`RunnerLink`).
//
// The wire is JSON-RPC lines both ways, which the runner already carries as
// opaque lines. After a restart the next host reattaches (`attach`). What it is
// handed back depends on the kind of process (`DurableProcessKind.replay`): an
// ACP agent's turn gets what its previous host had not handled; a Codex
// session gets everything since the chat last settled, and works out for itself
// what was handled (`handledUpTo`) and which of app-server's requests (an
// approval, a question) were already answered (`recovered.answered`).
//
// Responses to the previous host's own requests are never replayed to a
// request waiting for them: nothing here is, and their ids could collide with
// new ones. The new host's request ids start past the highest the previous one used.

import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  RUNNER_LOG,
  RunnerLink,
  inspectTurnDir,
  isAlive,
  isDetachingDurableTurns,
  runnerLogTail,
  keepRunnerLog,
  readJson,
  registerLiveTurn,
  retireTurn,
  SUPPORTED_RUNNER_PROTOCOLS,
  turnDirFor,
  unregisterLiveTurn,
  type Consumed,
  type DurableTurnRequest,
  type LiveTurn,
} from './durableTurn.js';
import {
  CLAUDE_STDERR,
  RUNNER_EXIT,
  RUNNER_IN,
  RUNNER_INFO,
  RUNNER_OUT,
  type RunnerExit,
} from './turnRunner.js';

type Rpc = Record<string, any>;

function parseObject(line: string): Rpc | undefined {
  try {
    const v = JSON.parse(line) as unknown;
    return typeof v === 'object' && v !== null ? (v as Rpc) : undefined;
  } catch {
    return undefined;
  }
}

function linesOf(path: string): string[] {
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter((l) => l.length > 0)
    : [];
}

/** What a process directory says about the Codex process it holds. */
export interface RecoveredCodexProcess {
  threadId?: string;
  threadPath?: string;
  /** The highest request id the previous host used, so new ones start past it. */
  maxRequestId: number;
  /** Ids of app-server's own requests that a host has already answered. */
  answered: Set<number | string>;
}

/**
 * Read what the process's host said to app-server (`in.jsonl`) and what it
 * answered (`out.jsonl`), to find the thread the process is on.
 */
export function recoverCodexProcess(dir: string): RecoveredCodexProcess {
  const methodById = new Map<number | string, string>();
  const answered = new Set<number | string>();
  let maxRequestId = 0;
  for (const line of linesOf(join(dir, RUNNER_IN))) {
    const m = parseObject(line);
    if (!m || m['id'] === undefined) continue;
    if (typeof m['method'] === 'string') {
      methodById.set(m['id'], m['method']);
      if (typeof m['id'] === 'number') maxRequestId = Math.max(maxRequestId, m['id']);
    } else answered.add(m['id']);
  }
  const out: RecoveredCodexProcess = { maxRequestId, answered };
  for (const line of linesOf(join(dir, RUNNER_OUT))) {
    const m = parseObject(line);
    if (!m || typeof m['method'] === 'string') continue;
    const method = methodById.get(m['id']);
    const result = m['result'] as Rpc | undefined;
    if (
      (method === 'thread/start' || method === 'thread/resume' || method === 'thread/fork') &&
      typeof result?.thread?.id === 'string'
    ) {
      out.threadId = result.thread.id;
      if (typeof result.thread.path === 'string') out.threadPath = result.thread.path;
    }
  }
  return out;
}

/**
 * Which lines of a turn's output a reattaching host is handed: those after the
 * point the previous host had handled, plus each request of app-server's it
 * had not answered. Responses are never replayed.
 */
export function shouldReplay(
  line: string,
  end: number,
  consumed: Consumed | null,
  answered: Set<number | string>,
): boolean {
  const m = parseObject(line);
  if (!m || typeof m['method'] !== 'string') return false;
  if (consumed === null || end > consumed.offset) return true;
  return m['id'] !== undefined && !answered.has(m['id']);
}

export interface DurableCodexSpec {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
}

export interface DurableCodexHandlers {
  /** One line app-server wrote, with the offset just past it in `out.jsonl`. */
  onLine(line: string, end: number): void;
  /** app-server is gone, or the runner is. `stopped` when its process ended; otherwise the runner could not be reached. */
  onExit(reason: string, stopped: boolean): void;
}

/**
 * Which process a runner holds. The class carries any JSON-RPC-over-lines
 * process, not only `codex app-server`: an ACP agent speaks the same shape and
 * rides the same runner.
 */
export interface DurableProcessKind {
  /** Shown in errors: "ChatGPT process exited". */
  name: string;
  /** Written to `turn.json` and used in log lines. */
  harness: string;
  /** What a reattaching host is handed: only what the previous host had not handled (the default), or all since the chat settled. */
  replay?: 'unhandled' | 'all';
}
const CODEX_KIND: DurableProcessKind = { name: 'ChatGPT', harness: 'codex', replay: 'all' };

/** The host's end of a chat's Codex (or ACP agent) runner. */
export class DurableCodexProcess implements LiveTurn {
  readonly chatId: string;
  readonly dir: string;
  private readonly link: RunnerLink;
  private finished = false;
  private replayUntil = 0;
  private handlers: DurableCodexHandlers | undefined;
  private answered: Set<number | string>;
  /** Recovered state, set when this process carries on a previous host's. */
  readonly recovered: RecoveredCodexProcess | undefined;

  constructor(
    private readonly req: DurableTurnRequest,
    private readonly kind: DurableProcessKind = CODEX_KIND,
  ) {
    this.link = new RunnerLink(req);
    this.chatId = req.chatId;
    this.dir = this.link.dir;
    this.recovered = req.attach ? recoverCodexProcess(this.dir) : undefined;
    this.answered = this.recovered?.answered ?? new Set();
  }

  get attaching(): boolean {
    return this.req.attach !== undefined;
  }
  get runnerUp(): boolean {
    return !this.finished && (this.link.connected || !this.link.detached);
  }
  get exited(): boolean {
    return this.finished;
  }
  /** Where in app-server's output the previous host had handled everything up to; nothing at or before it need be shown again. */
  get handledUpTo(): number {
    return this.link.consumed?.offset ?? 0;
  }

  /** Whether the previous host's runner can be carried on at all. */
  static attachable(req: DurableTurnRequest): boolean {
    const disk = inspectTurnDir(turnDirFor(req.config, req.chatId));
    return (
      disk !== undefined &&
      disk.state !== 'lost' &&
      SUPPORTED_RUNNER_PROTOCOLS.includes(disk.protocol)
    );
  }

  /** Wait for an ended turn's runner to go before starting over its directory (see `RunnerLink`). */
  awaitPreviousRunnerGone(timeoutMs?: number): Promise<void> {
    return this.link.awaitPreviousRunnerGone(timeoutMs);
  }

  /** Start a runner for a new turn and connect to it. */
  start(spec: DurableCodexSpec, handlers: DurableCodexHandlers): void {
    this.handlers = handlers;
    registerLiveTurn(this);
    const child = this.link.launch({
      harness: this.kind.harness,
      spec,
      onFail: (message) => this.fail(message),
    });
    child.on('exit', (code, signal) => {
      if (
        !this.finished &&
        !this.link.connected &&
        !this.link.detached &&
        !isDetachingDurableTurns() &&
        !existsSync(join(this.dir, RUNNER_EXIT))
      )
        this.fail(
          `the turn runner exited (${code ?? signal}) without reporting ${this.kind.harness}'s exit${runnerLogTail(join(this.dir, RUNNER_LOG))}`,
        );
    });
    this.follow(false);
  }

  /** Carry on a turn the previous host left running. */
  attach(handlers: DurableCodexHandlers): void {
    const disk = this.link.attachable(`durable ${this.kind.harness} turn`);
    this.handlers = handlers;
    registerLiveTurn(this);
    this.req.log.info(
      { chatId: this.chatId, state: disk.state, consumed: this.link.consumed },
      `durable ${this.kind.harness} turn: reattaching to a turn the previous host started`,
    );
    const outPath = join(this.dir, RUNNER_OUT);
    this.replayUntil = existsSync(outPath) ? statSync(outPath).size : 0;
    this.follow(disk.state !== 'live');
  }

  private follow(runnerFinished: boolean): void {
    this.link.follow(
      {
        line: (line, end) => this.onOut(line, end),
        ended: (exit) =>
          this.exit(
            `${this.kind.name} process exited (${exit?.signal ?? exit?.code ?? 'unknown'})`,
          ),
        retired: () => this.exit(`${this.kind.name} turn was retired`),
        unreachable: (message) => this.fail(message),
      },
      runnerFinished,
    );
  }

  private onOut(line: string, end: number): void {
    if (
      this.attaching &&
      this.kind.replay !== 'all' &&
      end <= this.replayUntil &&
      !shouldReplay(line, end, this.link.consumed, this.answered)
    )
      return;
    this.handlers?.onLine(line, end);
  }

  /** Say something to app-server. */
  write(line: string): void {
    if (this.finished || this.link.detached) throw new Error(`${this.kind.name} is not running`);
    this.link.send({ t: 'in', line });
  }

  /** Signal app-server's whole process group, via its runner. */
  kill(signal: NodeJS.Signals): void {
    if (this.finished || this.link.detached || isDetachingDurableTurns()) return;
    this.link.kill(signal);
  }

  /** The host has handled everything app-server said up to `offset`. */
  noteConsumed(offset: number, persist = true): void {
    this.link.noteConsumed(offset, -1, persist);
  }

  /** The chat has settled everything said so far: a reattach reads on from here. */
  noteSettled(): void {
    this.link.noteSettled(this.link.readOffset);
  }

  /** Bytes app-server has written to the runner's output. */
  outputBytes(): number {
    return statSync(join(this.dir, RUNNER_OUT)).size;
  }

  /** What the runner recorded of app-server's exit, once it has exited. */
  exitOf(): RunnerExit | undefined {
    return readJson<RunnerExit>(join(this.dir, RUNNER_EXIT));
  }

  persistConsumed(): void {
    this.link.persistConsumed();
  }

  /** Let go without ending anything: the next host reattaches. */
  detach(): void {
    this.link.detach();
  }

  /** Whether this process is letting go of the turn rather than ending it. */
  get letGo(): boolean {
    return this.link.detached || isDetachingDurableTurns();
  }

  /** app-server's own stderr tail, for the host log. */
  stderrTail(bytes = 8192): string[] {
    const path = join(this.dir, CLAUDE_STDERR);
    if (!existsSync(path)) return [];
    const text = readFileSync(path);
    return text
      .subarray(Math.max(0, text.length - bytes))
      .toString('utf8')
      .split('\n')
      .filter((l) => l.trim() !== '');
  }

  /**
   * The turn is over, or is being abandoned: end app-server and the runner and
   * remove the directory (unless a newer turn of the chat has taken it over).
   */
  release(): void {
    unregisterLiveTurn(this);
    if (this.letGo) return;
    this.finished = true;
    if (!this.link.ownsDir()) return;
    const info = readJson<{ pid?: number }>(join(this.dir, RUNNER_INFO));
    this.kill = () => undefined;
    if (this.link.socketOpen) this.link.writeRaw({ t: 'kill', signal: 'SIGKILL' });
    // The runner kills app-server's group on `kill`, then exits when it is
    // gone. Retire it outright if it does not.
    const timer = setTimeout(() => {
      if (this.link.ownsDir()) {
        keepRunnerLog(this.dir, 'unresponsive');
        retireTurn(this.dir);
      }
    }, 5000);
    timer.unref();
    const done = (): void => {
      clearTimeout(timer);
      if (this.link.ownsDir()) rmSync(this.dir, { recursive: true, force: true });
    };
    const poll = setInterval(() => {
      if (!info?.pid || !isAlive(info.pid) || existsSync(join(this.dir, RUNNER_EXIT))) {
        clearInterval(poll);
        done();
      }
    }, 50);
    poll.unref();
    this.link.endSocket();
  }

  private exit(reason: string): void {
    if (this.finished) return;
    this.finished = true;
    this.link.stop();
    this.handlers?.onExit(reason, true);
  }

  private fail(reason: string): void {
    if (this.finished) return;
    this.req.log.error(
      { chatId: this.chatId, err: reason },
      `durable ${this.kind.harness} turn failed`,
    );
    this.finished = true;
    this.link.stop();
    this.handlers?.onExit(reason, false);
  }
}
