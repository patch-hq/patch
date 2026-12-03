// Turns that outlive the host (spec/02 § Turns outlive the host).
//
// Every Claude turn runs under its own detached runner (`turnRunner.ts`) rather
// than as a child of the host. This module is the host's half: it starts the
// runner, and hands the Agent SDK a `SpawnedProcess` that talks to it over the
// runner's socket instead of over pipes the host owns. To the SDK nothing has
// changed — it writes stream-json to stdin and reads it from stdout.
//
// When the host restarts mid-turn, the next host builds the SAME `query()` for
// the chat (same options, same callbacks) and this module REATTACHES it to the
// runner instead of spawning a new claude:
//
//   - the SDK's `initialize` request is not forwarded (claude was initialised
//     by the first host and would refuse a second); the original answer, kept
//     in `out.jsonl`, is handed back under the new request id;
//   - the prompt the SDK writes is dropped — claude already has it;
//   - everything claude has said is replayed from the start, so the SDK and
//     `oneShotRun` rebuild their per-turn state (tool names, limit events),
//     and `oneShotRun` skips the envelopes the previous host had already
//     handled (`consumed.json`, written as each one is handled);
//   - a control request claude made that the previous host never answered —
//     a permission prompt, a hook — is delivered again, so the new host asks
//     it again; one it did answer (`in.jsonl` holds the answer) is not.
//
// Nothing here waits for an idle host: the point is that a restart can
// happen at any moment.

import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  rmSync,
  copyFileSync,
  writeFileSync,
} from 'node:fs';
import { connect, type Socket } from 'node:net';
import { uptime } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import { linkUserConfigIntoChatDir } from './claudeSpawn.js';
import { inWorkSlice } from './workSlice.js';
import {
  RUNNER_EXIT,
  RUNNER_IN,
  RUNNER_INFO,
  RUNNER_OUT,
  RUNNER_PROTOCOL,
  RUNNER_SOCKET,
  CLAUDE_STDERR,
  type RunnerExit,
} from './turnRunner.js';

export interface DurableTurnConfig {
  /** `<patchHome>/turns` — one directory per chat with a turn in flight. */
  turnsDir: string;
  /** How to start `bin/turn-runner`; the turn directory is appended. */
  runner: { command: string; args: string[] };
}

/**
 * How far the host got through a turn's output: every envelope of every
 * message whose line ends before `offset`, and the first `envelopes` of the
 * one ending AT `offset` (-1 = all of them).
 */
export interface Consumed {
  offset: number;
  envelopes: number;
}

export interface DurableTurnLog {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface DurableTurnRequest {
  config: DurableTurnConfig;
  chatId: string;
  /** The turn's id: minted when the turn is accepted, the same on `meta.pendingTurns` and in turn.json. */
  localId: string;
  /** The account the turn runs on, kept so a reattaching host blames the right one. */
  accountId?: string | undefined;
  /** Set when this run carries on a turn a previous host started. */
  attach?: { consumed: Consumed | null } | undefined;
  log: DurableTurnLog;
}

export const TURN_META = 'turn.json';
export const CONSUMED = 'consumed.json';
export const RUNNER_LOG = 'runner.log';
/** How much of claude's stderr a kept failure log carries. */
const KEPT_STDERR_BYTES = 32 * 1024;
/** The field each replayed/live line carries to `oneShotRun`, then loses. */
export const OFFSET_FIELD = '__patchOffset';

/**
 * The last of a runner's log, for an error about a runner that died: the
 * runner's own fatal message is the only account of why, and the log sits in a
 * directory that is gone once the turn is retired.
 */
export function runnerLogTail(logPath: string, maxChars = 600): string {
  let text: string;
  try {
    text = readFileSync(logPath, 'utf8').trim();
  } catch {
    return `; no runner log at ${logPath}`;
  }
  if (text === '') return `; the runner log ${logPath} is empty`;
  return `: ${text.length > maxChars ? text.slice(-maxChars) : text}`;
}

export function turnDirFor(config: DurableTurnConfig, chatId: string): string {
  return join(config.turnsDir, chatId);
}

/**
 * The pid of the agent process running this chat's turn, if its runner has
 * recorded one (under `claudePid` in the runner's info file, the name runners
 * of every build write).
 */
export function agentPidFor(config: DurableTurnConfig, chatId: string): number | undefined {
  return (
    readJson<{ claudePid?: number | null }>(join(turnDirFor(config, chatId), RUNNER_INFO))
      ?.claudePid ?? undefined
  );
}

export function writeJsonAtomic(path: string, value: unknown): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value)}\n`);
  renameSync(tmp, path);
}

export function readJson<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The runner protocols this host can talk to. */
export const SUPPORTED_RUNNER_PROTOCOLS: readonly number[] = [RUNNER_PROTOCOL];

/**
 * Whether `runner.json` was written before the machine last booted. A reboot
 * kills every runner but leaves its files, and pids restart low, so the old
 * pid is soon some other process: `isAlive` says yes and the stale socket
 * file is still there, and the host would attach to a runner that is gone.
 */
function writtenBeforeBoot(infoPath: string): boolean {
  const bootedAt = Date.now() - uptime() * 1000;
  return statSync(infoPath).mtimeMs < bootedAt - BOOT_SKEW_MS;
}
const BOOT_SKEW_MS = 5000;

export interface TurnOnDisk {
  dir: string;
  chatId: string;
  localId?: string;
  accountId?: string;
  /** The protocol the turn's runner speaks (1 when its runner.json predates the field). */
  protocol: number;
  /**
   * `live`: the runner is up (claude may or may not still be running);
   * `exited`: claude finished while no host was attached and everything it
   * said is on disk; `lost`: neither — the runner was killed (a reboot), so
   * the turn really was cut off.
   */
  state: 'live' | 'exited' | 'lost';
  consumed: Consumed | null;
}

/** What is on disk for `chatId`'s turn, or undefined when it has none. */
export function inspectTurn(config: DurableTurnConfig, chatId: string): TurnOnDisk | undefined {
  return inspectTurnDir(turnDirFor(config, chatId));
}

export function inspectTurnDir(dir: string): TurnOnDisk | undefined {
  const meta = readJson<{ chatId: string; localId?: string; accountId?: string }>(
    join(dir, TURN_META),
  );
  if (!meta) return undefined;
  const info = readJson<{ pid: number; protocol?: number }>(join(dir, RUNNER_INFO));
  const exited = existsSync(join(dir, RUNNER_EXIT));
  const live =
    !exited &&
    info !== undefined &&
    isAlive(info.pid) &&
    existsSync(join(dir, RUNNER_SOCKET)) &&
    !writtenBeforeBoot(join(dir, RUNNER_INFO));
  return {
    dir,
    chatId: meta.chatId,
    ...(meta.localId !== undefined ? { localId: meta.localId } : {}),
    ...(meta.accountId !== undefined ? { accountId: meta.accountId } : {}),
    protocol: info?.protocol ?? 1,
    state: exited ? 'exited' : live ? 'live' : 'lost',
    consumed: readJson<Consumed>(join(dir, CONSUMED)) ?? null,
  };
}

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
 * Where a turn leaves word that it finished: written as its directory is removed,
 * before the host has recorded the end in the chat's log, and cleared once it has. A
 * restart that finds it knows the turn completed, whatever the log says.
 */
function finishedMarker(config: DurableTurnConfig, chatId: string): string {
  return `${turnDirFor(config, chatId)}.finished`;
}

/** The id of the turn that finished without the host recording it, if one did. */
export function readFinished(config: DurableTurnConfig, chatId: string): string | undefined {
  return readJson<{ localId?: string }>(finishedMarker(config, chatId))?.localId;
}

export function clearFinished(config: DurableTurnConfig, chatId: string): void {
  rmSync(finishedMarker(config, chatId), { force: true });
}

/** Every chat that has a turn directory. */
export function listTurnDirs(config: DurableTurnConfig): string[] {
  if (!existsSync(config.turnsDir)) return [];
  return readdirSync(config.turnsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
}

const KEPT_LOGS = 20;

/**
 * A turn directory is deleted when its turn ends, and runner.log with it. When
 * the turn ended abnormally that log is the only record of why, so copy it to
 * `turn-failures/` beside the turns directory first (newest 20 kept).
 */
export function keepRunnerLog(dir: string, reason: string): void {
  const log = join(dir, RUNNER_LOG);
  if (!existsSync(log)) return;
  const dest = join(dirname(dirname(dir)), 'turn-failures');
  mkdirSync(dest, { recursive: true });
  const kept = join(dest, `${Date.now()}-${basename(dir)}-${reason}.log`);
  copyFileSync(log, kept);
  const stderr = join(dir, CLAUDE_STDERR);
  if (existsSync(stderr)) {
    const text = readFileSync(stderr);
    const tail = text.subarray(Math.max(0, text.length - KEPT_STDERR_BYTES)).toString('utf8');
    if (tail.trim() !== '')
      appendFileSync(kept, `--- claude stderr (last ${KEPT_STDERR_BYTES} bytes) ---\n${tail}`);
  }
  const old = readdirSync(dest).sort().slice(0, -KEPT_LOGS);
  for (const f of old) rmSync(join(dest, f), { force: true });
}

/**
 * End a turn nobody is going to carry on — its chat was deleted, or a new turn
 * is about to take its place — and remove its directory. Kills claude's whole
 * process group and the runner.
 */
export function retireTurn(dir: string): void {
  const info = readJson<{ pid?: number; claudePid?: number | null }>(join(dir, RUNNER_INFO));
  const kill = (target: number, signal: NodeJS.Signals): void => {
    try {
      process.kill(target, signal);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
    }
  };
  if (info?.claudePid) kill(-info.claudePid, 'SIGKILL');
  if (info?.pid && isAlive(info.pid)) kill(info.pid, 'SIGTERM');
  rmSync(dir, { recursive: true, force: true });
}

/**
 * The install folders live runners were started from. An install prunes old
 * version folders; a runner — and the patch tools server its claude may
 * restart — must keep the folder it came from (installer/main.ts).
 */
export function versionDirsInUse(turnsDir: string, versionsDir: string): Set<string> {
  const used = new Set<string>();
  if (!existsSync(turnsDir)) return used;
  const root = resolve(versionsDir);
  for (const name of readdirSync(turnsDir)) {
    let info: { pid?: number; script?: string | null } | undefined;
    try {
      info = readJson(join(turnsDir, name, RUNNER_INFO));
    } catch {
      continue;
    }
    if (!info?.pid || !info.script || !isAlive(info.pid)) continue;
    let dir = resolve(info.script);
    while (dirname(dir) !== dir && dirname(dir) !== root) dir = dirname(dir);
    if (dirname(dir) === root) used.add(dir);
  }
  return used;
}

// ---- The runner link: everything a turn keeps on disk and on its socket ------

/** What the owner of a link wants to hear about the runner. */
export interface RunnerLinkEvents {
  /** The turn has settled (finished, failed or been let go): nothing more matters. */
  isSettled(): boolean;
  /** A frame from the runner: `{t:'out',line,end}` or `{t:'exit',...}`. */
  frame(f: { t?: string; line?: string; end?: number } & Partial<RunnerExit>): void;
  /** The socket closed with no word from the runner; `exit` is what it left on disk, if anything. */
  closed(exit: RunnerExit | undefined): void;
  /** The turn directory was removed on purpose, so there is no runner to reach. */
  retired(): void;
  /** The runner could not be reached. */
  unreachable(message: string): void;
}

export interface RunnerLaunch {
  harness?: string | undefined;
  /** What the runner needs to start the agent; travels over its stdin, never a file. */
  spec: unknown;
  /** Called with the reason when the runner could not be started or its stdin failed. */
  onFail(message: string): void;
}

/**
 * The host's half of one turn's runner, for any provider. Claude (`DurableTurn`)
 * and Codex (`DurableCodexProcess`) differ only in the protocol spoken over
 * the frames; the runner process, `turn.json`, the socket and its retries, the
 * consumed offset and who owns the directory are all here.
 *
 * A turn directory belongs to one turn, named by `localId`. Directories are
 * per chat, so a newer turn of the chat reuses the one this turn made, and a
 * replaced turn must not remove or kill the runner of the turn that replaced it.
 */
export class RunnerLink {
  readonly chatId: string;
  readonly dir: string;
  consumed: Consumed | null;
  private consumedDirty = false;
  private sock: Socket | undefined;
  private queue: string[] = [];
  private buf = '';
  private letGo = false;

  constructor(private readonly req: DurableTurnRequest) {
    this.chatId = req.chatId;
    this.dir = turnDirFor(req.config, req.chatId);
    this.consumed = req.attach?.consumed ?? null;
  }

  get localId(): string {
    return this.req.localId;
  }
  get connected(): boolean {
    return this.sock !== undefined;
  }
  get detached(): boolean {
    return this.letGo;
  }

  /** Whether this turn still owns the directory (a newer turn of the chat has not taken it). */
  ownsDir(): boolean {
    const meta = readJson<{ localId?: string }>(join(this.dir, TURN_META));
    return meta === undefined || meta.localId === this.req.localId;
  }

  /** The turn on disk this link carries on, checked: the runner is not gone and speaks a protocol we do. */
  attachable(what: string): TurnOnDisk {
    const disk = inspectTurnDir(this.dir);
    if (!disk || disk.state === 'lost') {
      throw new Error(`${what}: nothing to reattach to for chat ${this.chatId}`);
    }
    if (!SUPPORTED_RUNNER_PROTOCOLS.includes(disk.protocol)) {
      throw new Error(
        `${what}: chat ${this.chatId}'s runner speaks protocol ${disk.protocol}; this host speaks ${SUPPORTED_RUNNER_PROTOCOLS.join(', ')}`,
      );
    }
    return disk;
  }

  /**
   * Start this turn's runner. A directory still on disk is a turn nobody will
   * carry on (restart recovery either carries a turn on or retires it): say so,
   * keep its log, and end it. `beforeRetire` lets the owner mark a turn of this
   * process that is the one being replaced.
   */
  launch(launch: RunnerLaunch, beforeRetire?: () => void): ChildProcess {
    const log = this.req.log;
    if (existsSync(this.dir)) {
      log.error(
        { chatId: this.chatId, dir: this.dir },
        'durable turn: a previous turn of this chat was still on disk; ending it',
      );
      keepRunnerLog(this.dir, 'leftover');
      beforeRetire?.();
      retireTurn(this.dir);
    }
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeJsonAtomic(join(this.dir, TURN_META), {
      chatId: this.chatId,
      localId: this.req.localId,
      ...(launch.harness !== undefined ? { harness: launch.harness } : {}),
      ...(this.req.accountId !== undefined ? { accountId: this.req.accountId } : {}),
      startedAt: Date.now(),
    });
    const logFd = openSync(join(this.dir, RUNNER_LOG), 'a');
    const command = inWorkSlice(this.req.config.runner.command, [
      ...this.req.config.runner.args,
      this.dir,
    ]);
    const child = spawn(command.command, command.args, {
      cwd: this.dir,
      // Its own session: launchd/systemd stopping the host, or the host's own
      // process group going, must not reach it.
      detached: true,
      stdio: ['pipe', 'ignore', logFd],
      windowsHide: true,
    });
    closeSync(logFd);
    const stdin = child.stdin as Writable;
    stdin.on('error', (err) => launch.onFail(`turn runner stdin: ${err.message}`));
    stdin.end(JSON.stringify(launch.spec));
    child.on('error', (err) => launch.onFail(`could not start the turn runner: ${err.message}`));
    child.unref();
    return child;
  }

  /** Connect to the runner's socket (it creates it a moment after it starts) and ask for everything from the start. */
  connect(events: RunnerLinkEvents, attempt = 0): void {
    const sock = connect(join(this.dir, RUNNER_SOCKET));
    sock.once('connect', () => {
      this.sock = sock;
      sock.setEncoding('utf8');
      sock.on('data', (chunk: string) => this.onData(chunk, events));
      sock.on('close', () => {
        if (events.isSettled() || this.letGo || isDetachingDurableTurns()) return;
        // Every frame the runner sent arrives before `close`, so an exit it
        // recorded but whose frame never came is still read from disk.
        events.closed(readJson<RunnerExit>(join(this.dir, RUNNER_EXIT)));
      });
      sock.on('error', () => undefined);
      sock.write(`${JSON.stringify({ t: 'attach', from: 0 })}\n`);
      for (const f of this.queue) sock.write(f);
      this.queue = [];
    });
    sock.once('error', (err: NodeJS.ErrnoException) => {
      if (this.sock === sock) return;
      if (!events.isSettled() && !this.letGo && !existsSync(this.dir)) {
        events.retired();
        return;
      }
      if (
        (err.code === 'ENOENT' || err.code === 'ECONNREFUSED') &&
        attempt < 400 &&
        !events.isSettled()
      ) {
        setTimeout(() => this.connect(events, attempt + 1), 25);
        return;
      }
      events.unreachable(`could not reach the turn runner: ${err.message}`);
    });
  }

  private onData(chunk: string, events: RunnerLinkEvents): void {
    this.buf += chunk;
    let nl = this.buf.indexOf('\n');
    while (nl !== -1) {
      const raw = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 1);
      nl = this.buf.indexOf('\n');
      if (this.letGo) return;
      const f = parseLine(raw);
      if (f) events.frame(f as Parameters<RunnerLinkEvents['frame']>[0]);
    }
  }

  /** Send a frame to the runner; held until the socket is up. */
  send(frame: unknown): void {
    if (this.letGo) return;
    const text = `${JSON.stringify(frame)}\n`;
    if (this.sock) this.sock.write(text);
    else this.queue.push(text);
  }

  /** Ask the runner to signal the agent's whole process group. */
  kill(signal: NodeJS.Signals): void {
    this.send({ t: 'kill', signal });
  }

  /** The host has handled the runner's output up to `offset` (and `envelopes` of the message ending there). */
  noteConsumed(offset: number, envelopes: number, persist = true): void {
    this.consumed = { offset, envelopes };
    this.consumedDirty = true;
    if (persist) this.persistConsumed();
  }

  persistConsumed(): void {
    if (!this.consumedDirty || this.consumed === null || !existsSync(this.dir)) return;
    writeJsonAtomic(join(this.dir, CONSUMED), this.consumed);
    this.consumedDirty = false;
  }

  /** Let go without ending anything: the next host reattaches. */
  detach(): void {
    this.persistConsumed();
    this.letGo = true;
    this.sock?.destroy();
  }

  /** End the socket politely, after a kill frame has been sent. */
  endSocket(): void {
    this.sock?.end();
  }
  get socketOpen(): boolean {
    return this.sock !== undefined && !this.sock.destroyed;
  }
  writeRaw(frame: unknown): void {
    this.sock?.write(`${JSON.stringify(frame)}\n`);
  }
}

// ---- Live turns in this process ---------------------------------------------

/**
 * What this process must let go of, not end, as it exits: a Claude turn
 * (`DurableTurn`) or a Codex one (`codexDurable.ts`).
 */
export interface LiveTurn {
  readonly chatId: string;
  readonly runnerUp: boolean;
  persistConsumed(): void;
  detach(): void;
}
const liveTurns = new Set<LiveTurn>();

export function registerLiveTurn(turn: LiveTurn): void {
  liveTurns.add(turn);
}
export function unregisterLiveTurn(turn: LiveTurn): void {
  liveTurns.delete(turn);
}
/** Whether this process is going down and must leave runners alone. */
export function isDetachingDurableTurns(): boolean {
  return detaching;
}
/**
 * Set as this process goes (graceful shutdown, a crash, an install's
 * restart). From then on nothing may kill a runner: the SDK's own exit hook
 * SIGTERMs every process it spawned, and here that would be the very turn
 * that is meant to carry on.
 */
let detaching = false;

// Registered when this module loads — before the SDK, which registers its own
// exit hook on its first spawn — so `detaching` is already set when the SDK's
// hook calls `kill` on each of our processes.
process.on('exit', () => {
  detaching = true;
  for (const t of liveTurns) t.persistConsumed();
});

/**
 * Let go of every turn without ending it, ahead of this process exiting. Each
 * runner keeps its claude going and the next host reattaches. After this the
 * SDK receives nothing more, so the turns stop being handled here at a point
 * `consumed.json` records exactly.
 */
export function detachDurableTurns(): number {
  detaching = true;
  for (const t of liveTurns) t.detach();
  return liveTurns.size;
}

/** Whether `chatId` has a turn running under a runner right now. */
export function hasDurableTurn(chatId: string): boolean {
  for (const t of liveTurns) if (t.chatId === chatId && t.runnerUp) return true;
  return false;
}

/** Test hook: forget a previous detach, as a fresh process would. */
export function resetDurableTurnsForTest(): void {
  detaching = false;
  liveTurns.clear();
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
   * How claude went, for a turn whose stream closed with no result: its exit
   * code and signal. Keeps the runner log (with claude's stderr) in
   * turn-failures, since the turn directory is removed when the turn ends.
   */
  describeCut(): string {
    keepRunnerLog(this.dir, 'cut');
    const exit = readJson<RunnerExit>(join(this.dir, RUNNER_EXIT));
    const code = exit?.code ?? this.proc?.exitCode ?? null;
    const signal = exit?.signal ?? this.proc?.exitSignal ?? null;
    const base = `claude exited code=${code} signal=${signal}`;
    // Why a process that exited on its own did so is on its stderr (a session it
    // could not resume, for one); the message carries the end of it.
    if (code === null || code === 0) return base;
    const stderr = join(this.dir, CLAUDE_STDERR);
    if (!existsSync(stderr)) return base;
    const tail = readFileSync(stderr, 'utf8').trim().slice(-300);
    return tail === '' ? base : `${base}: ${tail}`;
  }

  /** Log a warning about this turn to the host log. */
  warn(fields: Record<string, unknown>, msg: string): void {
    this.req.log.warn({ chatId: this.chatId, ...fields }, msg);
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

  /** The SDK's `spawnClaudeCodeProcess`. */
  spawn = (opts: SpawnOptions): SpawnedProcess => {
    linkUserConfigIntoChatDir(opts.env);
    liveTurns.add(this);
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
    const child = this.link.launch(
      {
        spec: { command: opts.command, args: opts.args, cwd: opts.cwd, env: opts.env },
        onFail: (message) => proc.fail(new Error(message)),
      },
      () => {
        // A turn of this chat still running in this process is the one being
        // replaced: its runner is about to be SIGTERMed, and that is an ending
        // it should report as a kill, not as a runner that died unexplained.
        for (const t of liveTurns)
          if (t !== this && t.chatId === this.chatId && t instanceof DurableTurn)
            t.proc?.supersede();
      },
    );
    child.on('exit', (code, signal) => {
      // Once connected, the socket closing is what reports a runner that went.
      // A runner whose directory has been removed was retired on purpose
      // (retireTurn SIGTERMs it, then deletes the directory): a kill, not a
      // runner that died unexplained. Same for one this turn itself asked to die.
      const retired = proc.superseded || proc.killed || !existsSync(this.dir);
      if (retired && !proc.finished) {
        proc.finish(code, signal);
      } else if (
        !proc.finished &&
        !proc.connected &&
        !detaching &&
        existsSync(join(this.dir, RUNNER_EXIT))
      ) {
        // claude was over before the host connected, and the runner wrote down
        // everything it said and how it ended: read that, whole, rather than
        // reporting a runner that "did not report" — the lost-session text sits
        // in claude's stderr, and a half-read exit is what let it be retried.
        proc.finishFromDisk();
      } else if (!proc.finished && !proc.connected && !detaching) {
        proc.fail(
          new Error(
            `the turn runner exited (${code ?? signal}) without reporting claude's exit${runnerLogTail(join(this.dir, RUNNER_LOG))}`,
          ),
        );
      }
    });
    proc.connect();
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
   * The run is over. A finished turn's directory goes; one this process is
   * letting go of stays for the next host. A run that ended with claude still
   * going (the SDK gave up on it) ends claude too, so nothing is left behind.
   */
  release(): void {
    if (detaching) return;
    liveTurns.delete(this);
    const proc = this.proc;
    if (!proc || proc.exited) {
      this.removeDirIfOwned();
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
    else if (this.req.localId !== undefined) {
      writeJsonAtomic(`${this.dir}.finished`, { localId: this.req.localId });
    }
    rmSync(this.dir, { recursive: true, force: true });
  }

  get isDetaching(): boolean {
    return detaching;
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
   * The first host got the turn's prompt to claude (a host killed before that left claude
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
  get connected(): boolean {
    return this.turn.link.connected;
  }
  private inBuf = '';
  // Reattach only.
  private newInitRequestId: string | undefined;
  private promptDropped = false;
  private hookMap = new Map<string, string>();
  private readonly issued = new Set<string>();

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

  connect(): void {
    this.turn.link.connect({
      isSettled: () => this.finished,
      frame: (f) => {
        if (f.t === 'out' && typeof f.line === 'string' && typeof f.end === 'number') {
          this.onOutput(f.line, f.end);
        } else if (f.t === 'exit') {
          this.finish(f.code ?? null, f.signal ?? null);
        }
      },
      closed: (exit) => {
        if (exit) this.finish(exit.code, exit.signal);
        else this.fail(new Error('lost the connection to the turn runner before claude exited'));
      },
      // A turn directory that is gone was retired on purpose: a kill, not a
      // runner that could not be reached.
      retired: () => this.finish(null, 'SIGTERM'),
      unreachable: (message) => this.fail(new Error(message)),
    });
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
      if (r.request?.subtype === 'initialize' && this.newInitRequestId === undefined) {
        // claude is already initialised; its first answer is replayed instead.
        this.newInitRequestId = r.request_id;
        this.hookMap = mapHookIds(this.attach?.initHooks ?? null, r.request.hooks ?? null);
        this.beginReplay();
        return;
      }
      this.issued.add(r.request_id);
    } else if (m?.['type'] === 'user' && !this.promptDropped && this.attach?.promptSent === true) {
      // claude has had this prompt since the first host sent it.
      this.promptDropped = true;
      return;
    } else if (m?.['type'] === 'control_response') {
      const id = (m as unknown as ControlResponseLine).response?.request_id;
      if (typeof id === 'string') this.attach?.answered.add(id);
    }
    this.frame({ t: 'in', line });
  }

  private beginReplay(): void {
    if (inspectTurnDir(this.turn.dir)?.state === 'live') {
      this.connect();
      return;
    }
    this.finishFromDisk();
  }

  /** claude finished while no host was attached: everything it said is on disk. */
  finishFromDisk(): void {
    const outPath = join(this.turn.dir, RUNNER_OUT);
    const text = existsSync(outPath) ? readFileSync(outPath) : Buffer.alloc(0);
    let start = 0;
    for (let i = 0; i < text.length; i += 1) {
      if (text[i] !== 0x0a) continue;
      this.onOutput(text.subarray(start, i).toString('utf8'), i + 1);
      start = i + 1;
    }
    const exit = readJson<RunnerExit>(join(this.turn.dir, RUNNER_EXIT));
    this.finish(exit?.code ?? null, exit?.signal ?? null);
  }

  // ---- stdout: what claude says ----

  private onOutput(line: string, end: number): void {
    if (this.mode === 'attach') {
      const m = parseLine(line);
      if (m?.['type'] === 'control_response') {
        const resp = (m as unknown as ControlResponseLine).response;
        if (resp?.request_id === this.attach?.initRequestId && this.newInitRequestId) {
          this.push(
            JSON.stringify({ ...m, response: { ...resp, request_id: this.newInitRequestId } }),
            end,
          );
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

  /** A newer turn of the same chat is retiring this one's runner. */
  superseded = false;
  supersede(): void {
    this.superseded = true;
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
    this.turn.logger.error({ chatId: this.turn.chatId, err: err.message }, 'durable turn failed');
    // The SDK listens for this from the moment it spawns; after it has let go
    // there is no one to tell but the log.
    if (this.listenerCount('error') > 0) this.emit('error', err);
    this.stdout.push(null);
  }
}
