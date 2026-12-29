// What a turn keeps on disk, under `<patchHome>/turns/<chatId>/`, and how to
// read, inspect and retire it (spec/02 § Turns outlive the host).

import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { uptime } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { hostMark } from './localKey.js';
import {
  CLAUDE_STDERR,
  RUNNER_EXIT,
  RUNNER_INFO,
  RUNNER_PROTOCOL,
  RUNNER_SOCKET,
} from './turnRunner.js';

export interface DurableTurnConfig {
  /** `<patchHome>/turns` — one directory per chat with a turn in flight. */
  turnsDir: string;
  /** How to start `bin/turn-runner`; the turn directory is appended. */
  runner: { command: string; args: string[] };
  /** What a runner's key is made from; the same after a restart, so the next host is known to it too. */
  secret: Buffer;
}

/**
 * How far the host got through a turn's output: every envelope of every
 * message whose line ends before `offset`, and the first `envelopes` of the
 * one ending AT `offset` (-1 = all of them).
 */
export interface Consumed {
  offset: number;
  envelopes: number;
  /** Everything before this was settled by the host; a reattaching host reads on from here. */
  settledOffset?: number;
}

export interface DurableTurnLog {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface DurableTurnRequest {
  config: DurableTurnConfig;
  chatId: string;
  /** What the directory is named, when the chat runs more than one turn at once. */
  dirName?: string | undefined;
  /** The turn's id: minted when the turn is accepted, the same on `meta.pendingTurn` and in turn.json. */
  localId: string;
  /** The account the turn runs on, kept so a reattaching host blames the right one. */
  accountId?: string | undefined;
  /** Whether the process is started for restricted turns, kept so a reattaching host knows. */
  restricted?: boolean | undefined;
  /** Set when this run carries on a turn a previous host started. */
  attach?: { consumed: Consumed | null } | undefined;
  log: DurableTurnLog;
}

export const TURN_META = 'turn.json';
export const CONSUMED = 'consumed.json';
export const RUNNER_LOG = 'runner.log';
/** How much of claude's stderr a kept failure log carries. */
const KEPT_STDERR_BYTES = 32 * 1024;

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

/** A turn's directory: named for the chat, or for `dirName` where a chat runs several at once (one per branch). */
export function turnDirFor(config: DurableTurnConfig, chatId: string, dirName = chatId): string {
  return join(config.turnsDir, dirName);
}

/** What the host says to the runner of `dir` to be taken for its host. */
export const runnerKey = (config: DurableTurnConfig, dir: string): string =>
  hostMark(config.secret, 'turn-runner', basename(dir));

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

/** Runners started by the host build before `out.jsonl` was the source of truth; they only ever finish the turns they are in. */
export const ATTACH_RUNNER_PROTOCOL = 1;

/** Runners that serve one turn: claude's stdin closes at its result, which a host sees as an ordinary exit. */
export const ONE_TURN_RUNNER_PROTOCOL = 2;

/** The first runners that serve a process for its whole life, as every later one does. */
export const SESSION_RUNNER_PROTOCOL = 3;

/** The runner protocols this host can talk to. */
export const SUPPORTED_RUNNER_PROTOCOLS: readonly number[] = [
  ATTACH_RUNNER_PROTOCOL,
  ONE_TURN_RUNNER_PROTOCOL,
  SESSION_RUNNER_PROTOCOL,
  RUNNER_PROTOCOL,
];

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
  /** The control-socket contract the process's tools server speaks (1 when its turn.json predates the field). */
  controlContract: number;
  /** Whether the process was started for restricted turns; absent when its turn.json predates the field. */
  restricted?: boolean;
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
export function inspectTurn(
  config: DurableTurnConfig,
  chatId: string,
  dirName?: string,
): TurnOnDisk | undefined {
  return inspectTurnDir(turnDirFor(config, chatId, dirName));
}

export function inspectTurnDir(dir: string): TurnOnDisk | undefined {
  const meta = readJson<{
    chatId: string;
    localId?: string;
    accountId?: string;
    controlContract?: number;
    restricted?: boolean;
  }>(join(dir, TURN_META));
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
    controlContract: meta.controlContract ?? 1,
    ...(meta.restricted !== undefined ? { restricted: meta.restricted } : {}),
    state: exited ? 'exited' : live ? 'live' : 'lost',
    consumed: readJson<Consumed>(join(dir, CONSUMED)) ?? null,
  };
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
 * End a turn nobody is going to carry on — its chat was deleted — and remove
 * its directory. Kills claude's whole process group and the runner: `runnerPid`
 * when the caller started it and so knows it before `runner.json` says.
 */
export function retireTurn(dir: string, runnerPid?: number): void {
  const info = readJson<{ pid?: number; claudePid?: number | null }>(join(dir, RUNNER_INFO));
  const pid = runnerPid ?? info?.pid;
  // The runner records claude's exit before it goes; macOS answers EPERM, not ESRCH, for a process group
  // whose only members are zombies, so EPERM means gone only once the child is known to have exited.
  const exited = existsSync(join(dir, RUNNER_EXIT));
  const kill = (target: number, signal: NodeJS.Signals): void => {
    try {
      process.kill(target, signal);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ESRCH' && !(code === 'EPERM' && exited)) throw e;
    }
  };
  if (info?.claudePid) kill(-info.claudePid, 'SIGKILL');
  if (pid && isAlive(pid)) kill(pid, 'SIGTERM');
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
