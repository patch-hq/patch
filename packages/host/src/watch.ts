// Durable background-execution primitive (`patch_watch`), replacing native
// `Bash`/`Agent` `run_in_background` (see sdkBackend.ts's `canUseTool` deny for
// those — this module is what an agent is pointed at instead).
//
// Why this exists (backgroundTaskStats.ts has the full story): a native
// backgrounded Bash/Agent call is spawned INSIDE the SDK's own process tree.
// The host never gets a pid for it — only an inherited output file it can
// `lsof` for, indirectly. That means the host can never truly kill one, and
// can never re-discover it across a restart. `patch_watch` fixes both by
// making the HOST itself the one that calls `spawn()`: it holds a real
// pid/pgid from the moment the process exists, so it can kill the whole
// group outright and can re-attach to a still-alive pid after its own
// restart (the persisted record is all either needs).
//
// Durability mirrors wake.ts's `WakeScheduler` (spec/02 § Self-wake): one
// record per task, persisted to disk with an atomic tmp-write + rename,
// before this function returns to its caller. The difference is the
// COMPLETION signal — a wake fires at a known instant, so a per-record
// `setTimeout` is exact; a watched process ends whenever it ends, so instead
// this runs ONE resident poll (`setInterval`, owned by the host process —
// same tier of code as `WakeScheduler`'s timers) that checks every persisted
// RUNNING record's liveness and delivers completion the moment it notices one
// has gone. That poll is deliberately the ONLY thing that ever calls
// `deliver()`: never a bash loop, never a `nohup`+watcher script spawned
// inside the watched command's own tree — that shape would just move today's
// bug (a background completion nobody outside the tree can observe) rather
// than fix it.

import { type ChildProcess, spawn } from 'node:child_process';
import {
  closeSync,
  statSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { z } from 'zod';
import { PermissionMode } from '@patch/wire';
import { DetachedProcesses } from './detachedProcess.js';
import { prompts, type PromptStore } from './promptStore.js';
import type { WatchLaunch } from './watchConfinement.js';

/** A background task, persisted at `<chatDir>/watch/<taskId>.json`. */
export const WatchRecord = z
  .object({
    chatId: z.string().min(1),
    taskId: z.string().min(1),
    /** One-line human description, as given to `patch_watch`. */
    description: z.string().min(1),
    /** The literal command string that was run (a future kill-button UI's command preview). */
    command: z.string().min(1),
    cwd: z.string().min(1),
    /** Where combined stdout+stderr is written. */
    outputFile: z.string().min(1),
    /** The detached process-group leader's pid (== its pgid). */
    pid: z.number().int(),
    startedAt: z.number().int(),
    /** Required wall-clock limit: the host kills the group when it is exceeded. */
    /** Optional only so records persisted before the limit existed still load; `start` always sets it. */
    timeoutSec: z.number().int().positive().optional(),
    /** Set once the host killed the task for exceeding `timeoutSec`. */
    timedOut: z.boolean().optional(),
    /** Per-watch check-in interval (seconds), set by the agent at start or by the user in the bar; absent = the host default. */
    checkInSec: z.number().int().positive().optional(),
    /** When the periodic check-in last went to the chat. */
    lastCheckInAt: z.number().int().optional(),
    /** Regex source: a complete output line matching it wakes the chat while the command keeps running. */
    wakeOnMatch: z.string().min(1).optional(),
    /** Bytes of the output file already scanned for `wakeOnMatch`. */
    matchOffset: z.number().int().nonnegative().optional(),
    /** Written by older versions; read so their files still parse, never used. */
    ownedByGoal: z.boolean().optional(),
    status: z.enum(['running', 'exited', 'stopped', 'failed']),
    /** Set once the task leaves `running`. Undefined = unknown (e.g. a
     *  restart re-attached to the pid and only ever observed it vanish). */
    exitCode: z.number().int().nullable().optional(),
    signal: z.string().nullable().optional(),
    endedAt: z.number().int().optional(),
    /** Sidecar the wrapper writes the real exit code to. Present = the host can tell "finished" from "killed by a host restart". */
    exitFile: z.string().min(1).optional(),
    /** The process's start time as the OS reports it, so a re-attach can tell the task from an unrelated process that inherited its pid after a reboot. */
    pidStart: z.string().min(1).optional(),
    /** Set when the process vanished with no exit code: the task was killed by a restart and is NOT re-run. */
    killed: z.boolean().optional(),
    /** false = never re-run after a machine reboot (command not safe to repeat). Absent = re-run. */
    rerunOnReboot: z.boolean().optional(),
    /** How many times a reboot made the host re-run this watch. */
    rerunCount: z.number().int().nonnegative().optional(),
    /** When the latest re-run started. A boot before it is not a reboot that killed it. */
    rerunAt: z.number().int().optional(),
    /** A restricted chat or turn started it: every turn it starts is restricted. */
    restricted: z.literal(true).optional(),
    /** The wider permission mode a person approved it to run under; absent, it runs under its chat's. */
    approvedMode: PermissionMode.optional(),
  })
  .passthrough();
export type WatchRecord = z.infer<typeof WatchRecord>;

export interface WatchSchedulerDeps {
  /** Deliver the (prefixed) completion message into the chat as a new turn. */
  deliver(chatId: string, message: string, restricted?: true): void | Promise<void>;
  /** The chat's on-disk dir (where `watch/` lives) — mirrors wake.ts's dep. */
  dirForChat(chatId: string): string;
  /**
   * What the chat's command is given on top of the host's environment: the chat's id and its
   * control-socket token, so `patch` run inside a watch calls as that chat, and as restricted for
   * as long as a restricted watch runs. Read at every spawn, a re-run after a reboot included;
   * nothing of it is kept in the record.
   */
  chatEnv(chatId: string, restricted: boolean): Record<string, string>;
  /** Every chatId known on disk — scanned each poll tick. */
  allChatIds(): string[];
  /** A watch record was written for this chat: it now has work the host must find at start. */
  onPersisted?(chatId: string): void;
  /** What the chat's running list shows of its watches may have changed; `quiet` for output progress that is only worth showing now and then. */
  onChange?(chatId: string, opts?: { quiet?: boolean }): void;
  /** What the command runs as, and where, under what the chat may do; throws when it may not run. */
  confine(
    chatId: string,
    command: string,
    within: string,
    restricted: boolean,
    approvedMode?: PermissionMode,
  ): WatchLaunch;
  /** A restricted watch runs in `cwd`; call what is returned once it has ended. */
  outsideWork?(cwd: string): () => void;
  now(): number;
  logger: Logger;
  /** Injectable so tests never spawn a real process. */
  spawnFn?: typeof spawn;
  generateTaskId?(): string;
  /** Injectable liveness probe for a bare pid (no live handle held). */
  isAlive?(pid: number): boolean;
  /** Injectable: the OS-reported start time of a pid (undefined = no such process). */
  processStart?(pid: number): string | undefined;
  /** Injectable: when the machine last booted (epoch ms). */
  bootTime?(): number | undefined;
  /** How often the resident poll runs. Default 3000ms. */
  pollMs?: number;
  /**
   * The periodic check-in, read afresh each tick so a settings change applies
   * to tasks already running. Default: every hour. The prompt is `agent.watch-check-in`.
   */
  checkIn?(): { intervalMs: number };
  setIntervalFn?(cb: () => void, ms: number): ReturnType<typeof setInterval>;
  clearIntervalFn?(t: ReturnType<typeof setInterval>): void;
}

const WATCH_DIR = 'watch';
/** Metadata tag on the delivered turn — data not directive, like wake.ts's `[wake]`. */
export const WATCH_PREFIX = '[watch]';

type WatchText = Pick<WatchRecord, 'description' | 'command' | 'taskId'>;

const watchTurn = (id: string, values: Record<string, string>, store: PromptStore): string =>
  `${WATCH_PREFIX} ${store.render(id, values)}`;

/** The turn text for a watch that was killed (host restart or reboot) and was not re-run. */
export function watchKilledMessage(
  rec: WatchText,
  cause: string,
  tail: string,
  store: PromptStore = prompts,
): string {
  return watchTurn(
    'watch.killed',
    {
      description: rec.description,
      cause,
      command: rec.command,
      tail: tail === '' ? '(none)' : tail,
      taskId: rec.taskId,
    },
    store,
  );
}

/** The turn text for a watch a reboot killed whose automatic re-run failed. */
export function watchRerunFailedMessage(
  rec: WatchText,
  error: string,
  store: PromptStore = prompts,
): string {
  return watchTurn(
    'watch.rerun-failed',
    { description: rec.description, error, command: rec.command },
    store,
  );
}

/** The turn text for a watch restarted after a reboot. */
export function watchRestartedMessage(
  rec: WatchText,
  remaining: string,
  store: PromptStore = prompts,
): string {
  return watchTurn(
    'watch.restarted',
    { description: rec.description, remaining, taskId: rec.taskId },
    store,
  );
}

/** The turn text for a watch that hit its timeout. */
export function watchTimedOutMessage(
  rec: WatchText,
  after: string,
  store: PromptStore = prompts,
): string {
  return watchTurn(
    'watch.timed-out',
    { description: rec.description, after, command: rec.command, taskId: rec.taskId },
    store,
  );
}

/** The turn text for lines a running watch printed that matched its wake pattern. `more` is already rendered. */
export function watchMatchMessage(
  rec: WatchText & Pick<WatchRecord, 'wakeOnMatch'>,
  count: number,
  shown: string,
  more: string,
  store: PromptStore = prompts,
): string {
  return watchTurn(
    'watch.match',
    {
      description: rec.description,
      lines: count === 1 ? 'a line' : `${count} lines`,
      pattern: rec.wakeOnMatch ?? '',
      taskId: rec.taskId,
      shown,
      more,
    },
    store,
  );
}

/** The turn text for a watch that has finished: `summary` says how. */
export function watchFinishedMessage(
  rec: WatchText,
  summary: string,
  store: PromptStore = prompts,
): string {
  return watchTurn(
    'watch.finished',
    { description: rec.description, summary, command: rec.command, taskId: rec.taskId },
    store,
  );
}

/** The turn text for a periodic check-in on a running watch: the check-in prompt with its {names} filled. */
export function watchCheckInMessage(
  vars: Record<string, string>,
  store: PromptStore = prompts,
): string {
  return watchTurn('agent.watch-check-in', vars, store);
}
const DEFAULT_POLL_MS = 3_000;
export const DEFAULT_CHECK_IN_MS = 60 * 60 * 1000;

/** What a running watch last printed: its final non-empty line and when it was written. */
export interface WatchProgress {
  lastLine?: string;
  lastOutputAt?: number;
}

/** Progress only needs the last non-empty line, so read just the file's tail, never the whole (possibly huge) output. */
const PROGRESS_TAIL_BYTES = 16 * 1024;
/** Most output a single tick scans for `wakeOnMatch`, and most matching lines one wake carries. */
const MATCH_SCAN_BYTES = 1024 * 1024;
const MAX_MATCH_LINES_PER_WAKE = 20;

/** Most of a task's output one `patch_watch_output` call reads and returns: the end of the file. */
export const WATCH_OUTPUT_MAX_BYTES = 1024 * 1024;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/**
 * The end of an output file, at most `WATCH_OUTPUT_MAX_BYTES` of it. When the
 * file is longer, the read starts at the first whole line inside that window.
 */
function readOutputEnd(outputFile: string): { text: string; size: number; cut: boolean } {
  let size: number;
  try {
    size = statSync(outputFile).size;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { text: '', size: 0, cut: false };
    throw err;
  }
  const len = Math.min(size, WATCH_OUTPUT_MAX_BYTES);
  const buf = Buffer.alloc(len);
  let read = 0;
  if (len > 0) {
    const fd = openSync(outputFile, 'r');
    try {
      read = readSync(fd, buf, 0, len, size - len);
    } finally {
      closeSync(fd);
    }
  }
  const cut = size > len;
  let start = 0;
  if (cut) {
    // Drop the partial first line (and any split multi-byte character with it).
    const nl = buf.indexOf(0x0a);
    start = nl >= 0 && nl + 1 < read ? nl + 1 : 0;
  }
  return { text: buf.subarray(start, read).toString('utf8'), size, cut };
}

export function readProgress(outputFile: string): WatchProgress {
  return readProgressSince(outputFile).progress;
}

/** The output file's last line and time; a file whose size and mtime are those of `known` is not opened again. */
export function readProgressSince(
  outputFile: string,
  known?: { progress: WatchProgress; size: number },
): { progress: WatchProgress; size: number } {
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(outputFile);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { progress: {}, size: -1 };
    throw err;
  }
  if (
    known !== undefined &&
    known.size === st.size &&
    known.progress.lastOutputAt === Math.floor(st.mtimeMs)
  )
    return known;
  const len = Math.min(st.size, PROGRESS_TAIL_BYTES);
  const buf = Buffer.alloc(len);
  if (len > 0) {
    const fd = openSync(outputFile, 'r');
    try {
      readSync(fd, buf, 0, len, st.size - len);
    } finally {
      closeSync(fd);
    }
  }
  const lines = buf.toString('utf8').split('\n');
  let last: string | undefined;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = (lines[i] ?? '').trim();
    if (l !== '') {
      last = l;
      break;
    }
  }
  return {
    progress: {
      ...(last !== undefined ? { lastLine: last } : {}),
      lastOutputAt: Math.floor(st.mtimeMs),
    },
    size: st.size,
  };
}

function formatDuration(ms: number): string {
  const m = Math.floor(ms / 60_000);
  return m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}

export class WatchScheduler {
  private readonly liveHandles = new Map<string, ChildProcess>();
  private readonly spawnFn: typeof spawn;
  private readonly detached: DetachedProcesses;
  private readonly generateTaskId: () => string;
  private readonly setIntervalFn: (cb: () => void, ms: number) => ReturnType<typeof setInterval>;
  private readonly clearIntervalFn: (t: ReturnType<typeof setInterval>) => void;
  private readonly timer: ReturnType<typeof setInterval>;
  /**
   * Chats that may have a running watch. The tick visits only these, so it
   * does not stat/readdir every chat on disk every 3 s (that blocked the host
   * main thread for seconds with ~1,000 chats). Filled by one full scan on the
   * first tick, then by `writeRecord`; a chat leaves once nothing runs in it.
   */
  private activeChats: Set<string> | null = null;
  private readonly records = new Map<string, Map<string, WatchRecord>>();
  /** Each watch's last output line and time as the tick (and every write) last saw them, so listing never reads a file. */
  private readonly progress = new Map<string, { progress: WatchProgress; size: number }>();

  /** Each restricted watch running, with what to call at its end. */
  private readonly outsideWork = new Map<string, () => void>();

  constructor(private readonly deps: WatchSchedulerDeps) {
    this.spawnFn = deps.spawnFn ?? spawn;
    this.detached = new DetachedProcesses({
      ...(deps.isAlive ? { isAlive: deps.isAlive } : {}),
      ...(deps.processStart ? { processStart: deps.processStart } : {}),
      ...(deps.bootTime ? { bootTime: deps.bootTime } : {}),
      spawn: this.spawnFn,
    });
    this.generateTaskId = deps.generateTaskId ?? (() => randomUUID());
    this.setIntervalFn = deps.setIntervalFn ?? ((cb, ms) => setInterval(cb, ms));
    this.clearIntervalFn = deps.clearIntervalFn ?? ((t) => clearInterval(t));
    // Resident from construction: unlike wake's per-record timers, there is
    // nothing to "arm" — records load from disk on first use, so a host
    // restart needs no explicit re-load step at all.
    this.timer = this.setIntervalFn(() => void this.tick(), deps.pollMs ?? DEFAULT_POLL_MS);
  }

  private dirFor(chatId: string): string {
    return join(this.deps.dirForChat(chatId), WATCH_DIR);
  }

  private filePath(chatId: string, taskId: string): string {
    return join(this.dirFor(chatId), `${taskId}.json`);
  }

  private writeRecord(rec: WatchRecord): void {
    const dir = this.dirFor(rec.chatId);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const path = this.filePath(rec.chatId, rec.taskId);
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(rec), 'utf8');
    renameSync(tmp, path); // atomic — a crash mid-write can't corrupt the record
    this.recordsOf(rec.chatId).set(rec.taskId, rec);
    if (rec.status !== 'running') this.progress.delete(rec.taskId);
    this.noteOutsideWork(rec);
    this.activeChats?.add(rec.chatId);
    this.deps.onPersisted?.(rec.chatId);
    this.deps.onChange?.(rec.chatId);
  }

  /** The chat's records, read from disk the first time and held from then on: this class is their only writer. */
  private recordsOf(chatId: string): Map<string, WatchRecord> {
    let records = this.records.get(chatId);
    if (records) return records;
    records = new Map();
    const dir = this.dirFor(chatId);
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      if (!name.endsWith('.json')) continue;
      const rec = this.parseRecord(chatId, join(dir, name));
      if (rec) records.set(rec.taskId, rec);
    }
    this.records.set(chatId, records);
    return records;
  }

  private parseRecord(chatId: string, path: string): WatchRecord | null {
    try {
      return WatchRecord.parse(JSON.parse(readFileSync(path, 'utf8')));
    } catch (err) {
      this.deps.logger.warn({ chatId, path, err }, 'watch: corrupt record, dropping');
      return null;
    }
  }

  private readOne(chatId: string, taskId: string): WatchRecord | null {
    return this.recordsOf(chatId).get(taskId) ?? null;
  }

  /**
   * Spawn `command` as a detached process group and persist its record
   * BEFORE returning — mirrors wake.ts's "persisted before armed".
   */
  start(opts: {
    chatId: string;
    command: string;
    description: string;
    cwd: string;
    timeoutSec: number;
    checkInSec?: number;
    wakeOnMatch?: string;
    rerunOnReboot?: boolean;
    restricted?: boolean;
    approvedMode?: PermissionMode;
  }): WatchRecord {
    if (opts.wakeOnMatch !== undefined) {
      try {
        new RegExp(opts.wakeOnMatch);
      } catch (err) {
        throw new Error(
          `patch_watch: wakeOnMatch is not a valid regular expression: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    const { chatId, command, cwd, restricted = false, approvedMode } = opts;
    const run = this.deps.confine(chatId, command, cwd, restricted, approvedMode);
    const taskId = this.generateTaskId();
    const dir = this.dirFor(opts.chatId);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const outputFile = join(dir, `${taskId}.output`);
    const exitFile = join(dir, `${taskId}.exit`);
    let child: ChildProcess;
    try {
      child = this.spawnProcess(chatId, taskId, run, outputFile, exitFile, restricted);
    } catch (err) {
      rmSync(outputFile, { force: true });
      throw err;
    }
    const pidStart = this.detached.startOf(child.pid!);
    const rec: WatchRecord = {
      chatId: opts.chatId,
      taskId,
      description: opts.description,
      command: opts.command,
      cwd: run.cwd,
      outputFile,
      exitFile,
      pid: child.pid!,
      ...(pidStart !== undefined ? { pidStart } : {}),
      startedAt: this.deps.now(),
      timeoutSec: opts.timeoutSec,
      ...(opts.checkInSec !== undefined ? { checkInSec: opts.checkInSec } : {}),
      ...(opts.wakeOnMatch !== undefined ? { wakeOnMatch: opts.wakeOnMatch, matchOffset: 0 } : {}),
      ...(opts.rerunOnReboot !== undefined ? { rerunOnReboot: opts.rerunOnReboot } : {}),
      ...(opts.restricted ? { restricted: true as const } : {}),
      ...(opts.approvedMode !== undefined ? { approvedMode: opts.approvedMode } : {}),
      status: 'running',
    };
    this.writeRecord(rec);
    this.liveHandles.set(taskId, child);
    return rec;
  }

  private spawnProcess(
    chatId: string,
    taskId: string,
    run: WatchLaunch,
    outputFile: string,
    exitFile: string,
    restricted: boolean,
  ): ChildProcess {
    rmSync(exitFile, { force: true });
    const fd = openSync(outputFile, 'a');
    let child: ChildProcess;
    try {
      child = this.detached.launch({
        argv: run.argv,
        exitFile,
        cwd: run.cwd,
        env: { ...process.env, ...this.deps.chatEnv(chatId, restricted) },
        stdio: ['ignore', fd, fd],
      });
    } finally {
      // The child dup'd the fd during spawn; our copy is no longer needed.
      closeSync(fd);
    }
    // A spawn that cannot start (a missing cwd, no /bin/sh) reports it as an
    // 'error' event, and one with no listener would crash the host — so the
    // listener goes on before anything below can throw.
    child.on('error', (err) => {
      this.deps.logger.warn({ chatId, taskId, err }, 'watch: process error');
    });
    if (child.pid === undefined) {
      throw new Error(`patch_watch: failed to spawn command: ${run.argv.join(' ')}`);
    }
    return child;
  }

  /**
   * The watch's last output line and time. A running watch's comes only from the tick, so the tick
   * is what notices it moved; an ended one is read once and kept.
   */
  progressOf(rec: WatchRecord): WatchProgress {
    const held = this.progress.get(rec.taskId)?.progress;
    if (held !== undefined || rec.status === 'running') return held ?? {};
    return this.refreshProgress(rec);
  }

  /** Read the watch's output now and keep it; `moved` is whether it differs from what was kept. */
  private refreshProgress(rec: WatchRecord): WatchProgress & { moved: boolean } {
    const was = this.progress.get(rec.taskId);
    const read = readProgressSince(rec.outputFile, was);
    const next = read.progress;
    this.progress.set(rec.taskId, read);
    return {
      ...next,
      moved:
        was?.progress.lastLine !== next.lastLine ||
        was?.progress.lastOutputAt !== next.lastOutputAt,
    };
  }

  /** Every watch this chat has running or has ended, newest first. */
  list(chatId: string): WatchRecord[] {
    return [...this.recordsOf(chatId).values()].sort((a, b) => b.startedAt - a.startedAt);
  }

  /** How many of this chat's watches are still running. */
  count(chatId: string): number {
    let n = 0;
    for (const rec of this.recordsOf(chatId).values()) if (rec.status === 'running') n += 1;
    return n;
  }

  /**
   * The task's combined stdout+stderr, optionally just the last `tail` lines.
   * Only the end of the file is ever read (`WATCH_OUTPUT_MAX_BYTES`): a watch
   * can run for days and write gigabytes, and the host is one process shared
   * by every chat. When the start is left out, the first line says so and
   * names the file that holds all of it.
   */
  output(chatId: string, taskId: string, tail?: number): string {
    const rec = this.readOne(chatId, taskId);
    if (!rec) throw new Error(`patch_watch_output: no such task ${taskId}`);
    if (tail === 0) return '';
    const { text, size, cut } = readOutputEnd(rec.outputFile);
    const notice = cut
      ? `[earlier output not shown: the last ${formatBytes(Buffer.byteLength(text))} of ${formatBytes(size)} is below; the whole output is in ${rec.outputFile}]\n`
      : '';
    if (tail === undefined) return notice + text;
    const lines = text.split('\n');
    // A trailing '' from the final newline shouldn't count as a "line".
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    // The notice only matters when the lines asked for reach past what was read.
    return (cut && tail > lines.length ? notice : '') + lines.slice(-tail).join('\n');
  }

  /**
   * Stop a running task: SIGKILL the whole process group outright (mirrors
   * terminal.ts's `end()` — no SIGTERM grace period, deliberately: a watched
   * command is an unattended batch job, not an interactive one that might
   * want to flush state on a clean shutdown, and a host that might itself
   * restart moments later has no window to wait in anyway). Marks the record
   * `stopped` immediately and does NOT call `deliver` — the caller already
   * knows synchronously that it stopped the task; `deliver` is reserved for
   * completions the poller notices on its own.
   */
  stop(chatId: string, taskId: string): boolean {
    const rec = this.readOne(chatId, taskId);
    if (!rec || rec.status !== 'running') return false;
    this.killGroup(rec); // negative pid = the whole process group
    this.writeRecord({ ...rec, status: 'stopped', endedAt: this.deps.now() });
    this.liveHandles.delete(taskId);
    return true;
  }

  /**
   * Boot: nothing to arm (see the class comment) — this only logs how many
   * in-flight tasks this host is resuming, for observability parity with
   * `WakeScheduler.loadAll()`.
   */
  loadAll(chatIds: string[] = this.deps.allChatIds()): void {
    let running = 0;
    for (const chatId of chatIds) {
      for (const rec of this.list(chatId)) {
        if (rec.status === 'running') running++;
      }
    }
    if (running > 0) {
      this.deps.logger.info(
        { running },
        'watch: resuming in-flight background tasks after restart',
      );
    }
  }

  /** Chats that have a running watch: the ones the tick visits, and the ones a restarted host publishes a list for. */
  activeChatIds(): string[] {
    this.activeChats ??= new Set(
      this.deps.allChatIds().filter((id) => {
        if (this.count(id) > 0) return true;
        this.records.delete(id);
        return false;
      }),
    );
    return [...this.activeChats];
  }

  /** The resident poll: notice every RUNNING record whose process has ended. */
  private async tick(): Promise<void> {
    for (const chatId of this.activeChatIds()) {
      const records = this.list(chatId);
      if (!records.some((r) => r.status === 'running')) this.activeChats?.delete(chatId);
      let moved = false;
      for (const listed of records) {
        // One record the host cannot read or write (EACCES, EMFILE) is that
        // watch's failure, logged; escaping the interval callback it exited
        // the host, and every chat on it, every three seconds after restart.
        try {
          if (listed.status === 'running' && this.refreshProgress(listed).moved) moved = true;
          await this.tickOne(listed);
        } catch (err) {
          this.deps.logger.error(
            { chatId: listed.chatId, taskId: listed.taskId, err },
            'watch: checking a running watch failed',
          );
        }
      }
      if (moved) this.deps.onChange?.(chatId, { quiet: true });
    }
  }

  private async tickOne(listed: WatchRecord): Promise<void> {
    // The tick's list is a snapshot and earlier records awaited (deliveries can
    // take a whole agent turn): re-read so a watch stopped since is left
    // stopped, not overwritten with a stale 'running' record.
    let rec = this.runningNow(listed);
    if (!rec) return;
    if (rec.timeoutSec !== undefined && this.deps.now() - rec.startedAt > rec.timeoutSec * 1000) {
      await this.timeOut(rec);
      return;
    }
    // Each delivery below can take a whole agent turn, in which the agent may
    // stop the watch, it may end, or another tick may advance it: every step
    // works from the record as it is on disk now, never the one read before.
    await this.wakeOnMatches(rec);
    rec = this.runningNow(rec);
    if (!rec) return;
    await this.checkInIfDue(rec);
    rec = this.runningNow(rec);
    if (!rec) return;
    const handle = this.liveHandles.get(rec.taskId);
    if (handle) {
      // Node tracks a spawned child's exit internally regardless of
      // whether an 'exit' listener is attached, so this read is exact —
      // real exit code/signal — without this tick relying on that event
      // ever having fired (the poll is still what NOTICES it).
      if (handle.exitCode !== null || handle.signalCode !== null) {
        this.liveHandles.delete(rec.taskId);
        await this.complete(rec, handle.exitCode, handle.signalCode);
      }
      return;
    }
    // Re-attached after a restart: no handle, just the bare pid.
    if (!this.detached.isOurs(rec)) {
      await this.settleOrphan(rec);
    }
  }

  /** One an earlier host process started is noted at its first poll. */
  private noteOutsideWork(rec: WatchRecord): void {
    const ended = this.outsideWork.get(rec.taskId);
    if (rec.status !== 'running') {
      this.outsideWork.delete(rec.taskId);
      ended?.();
    } else if (rec.restricted && ended === undefined && this.deps.outsideWork) {
      this.outsideWork.set(rec.taskId, this.deps.outsideWork(rec.cwd));
    }
  }

  /** The record as it is on disk now, or null unless it is still running. */
  private runningNow(rec: WatchRecord): WatchRecord | null {
    const fresh = this.readOne(rec.chatId, rec.taskId);
    if (fresh !== null) this.noteOutsideWork(fresh);
    return fresh !== null && fresh.status === 'running' ? fresh : null;
  }

  private killGroup(rec: WatchRecord): void {
    this.detached.killGroup(rec, this.liveHandles.get(rec.taskId));
  }

  /**
   * A re-attached record whose process is gone. With a sidecar exit code it
   * finished on its own; without one it was killed (host restart or reboot).
   * Patch never re-runs it — the agent is told and decides. Records from
   * before the sidecar existed can't be told apart and keep the old "exit
   * status unknown" completion.
   */
  private async settleOrphan(rec: WatchRecord): Promise<void> {
    if (rec.exitFile === undefined) return this.complete(rec, null, null);
    // Against the latest (re)start, not the first: `startedAt` stays put across
    // a re-run (the timeout counts from it), so every later death of a re-run
    // watch would otherwise read as another reboot and be re-run again.
    const gone = this.detached.stateOf({
      ...rec,
      exitFile: rec.exitFile,
      startedAt: rec.rerunAt ?? rec.startedAt,
    });
    if (gone.state === 'exited') return this.complete(rec, gone.code, null);
    if (gone.state === 'running') return;
    if (gone.rebooted && rec.rerunOnReboot !== false) return this.rerunAfterReboot(rec);
    const cause = DetachedProcesses.cause(gone.rebooted);
    this.writeRecord({
      ...rec,
      status: 'failed',
      killed: true,
      exitCode: null,
      signal: null,
      endedAt: this.deps.now(),
    });
    const tail = this.output(rec.chatId, rec.taskId, 10);
    await this.send(rec, watchKilledMessage(rec, cause, tail));
  }

  /**
   * A reboot killed the watch: run the same command again in the same cwd. The
   * record keeps its task id, output file and `startedAt`, so the original
   * timeout keeps counting and only the remaining time is left. Watches are
   * mostly idempotent wait/poll scripts; one that is not opts out with
   * `rerunOnReboot: false`. A failed respawn is reported, never swallowed.
   */
  private async rerunAfterReboot(rec: WatchRecord): Promise<void> {
    const { restricted = false } = rec;
    let child: ChildProcess;
    try {
      child = this.spawnProcess(
        rec.chatId,
        rec.taskId,
        this.deps.confine(rec.chatId, rec.command, rec.cwd, restricted, rec.approvedMode),
        rec.outputFile,
        rec.exitFile!,
        restricted,
      );
    } catch (err) {
      this.deps.logger.error(
        { chatId: rec.chatId, taskId: rec.taskId, err },
        'watch: re-run failed',
      );
      this.writeRecord({
        ...rec,
        status: 'failed',
        killed: true,
        exitCode: null,
        signal: null,
        endedAt: this.deps.now(),
      });
      await this.send(
        rec,
        watchRerunFailedMessage(rec, err instanceof Error ? err.message : String(err)),
      );
      return;
    }
    const pidStart = this.detached.startOf(child.pid!);
    const { pidStart: _old, ...rest } = rec;
    this.writeRecord({
      ...rest,
      pid: child.pid!,
      ...(pidStart !== undefined ? { pidStart } : {}),
      rerunCount: (rec.rerunCount ?? 0) + 1,
      rerunAt: this.deps.now(),
      status: 'running',
    });
    this.liveHandles.set(rec.taskId, child);
    const remaining = Math.max(0, (rec.timeoutSec ?? 0) * 1000 - (this.deps.now() - rec.startedAt));
    await this.send(rec, watchRestartedMessage(rec, formatDuration(remaining)));
  }

  private async timeOut(rec: WatchRecord): Promise<void> {
    this.killGroup(rec);
    this.liveHandles.delete(rec.taskId);
    this.writeRecord({
      ...rec,
      status: 'failed',
      timedOut: true,
      signal: 'SIGKILL',
      endedAt: this.deps.now(),
    });
    await this.send(rec, watchTimedOutMessage(rec, formatDuration((rec.timeoutSec ?? 0) * 1000)));
  }

  private checkInConfig(): { intervalMs: number } {
    return this.deps.checkIn?.() ?? { intervalMs: DEFAULT_CHECK_IN_MS };
  }

  /** When the next check-in for a running task is due. */
  nextCheckInAt(rec: WatchRecord): number {
    const intervalMs =
      rec.checkInSec !== undefined ? rec.checkInSec * 1000 : this.checkInConfig().intervalMs;
    return (rec.lastCheckInAt ?? rec.startedAt) + intervalMs;
  }

  /**
   * Change a running task's check-in interval. The clock restarts now, so the
   * next check-in is one new interval away rather than possibly already due.
   */
  setCheckIn(chatId: string, taskId: string, checkInSec: number): boolean {
    const rec = this.readOne(chatId, taskId);
    if (!rec || rec.status !== 'running') return false;
    this.writeRecord({ ...rec, checkInSec, lastCheckInAt: this.deps.now() });
    return true;
  }

  /**
   * Deliver complete output lines that match the record's `wakeOnMatch`, while
   * the command keeps running. Scans only bytes written since the last scan
   * (`matchOffset`), stops at the last newline so a half-written line is never
   * matched, and sends one message per tick however many lines matched.
   */
  private async wakeOnMatches(rec: WatchRecord): Promise<void> {
    if (rec.wakeOnMatch === undefined) return;
    const from = rec.matchOffset ?? 0;
    let size: number;
    try {
      size = statSync(rec.outputFile).size;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    if (size <= from) return;
    const len = Math.min(size - from, MATCH_SCAN_BYTES);
    const buf = Buffer.alloc(len);
    const fd = openSync(rec.outputFile, 'r');
    try {
      readSync(fd, buf, 0, len, from);
    } finally {
      closeSync(fd);
    }
    const lastNl = buf.lastIndexOf(0x0a);
    if (lastNl < 0) {
      // No newline in a full-size chunk: skip it rather than stall behind one endless line.
      if (len < MATCH_SCAN_BYTES) return;
      this.writeRecord({ ...rec, matchOffset: from + len });
      return;
    }
    const re = new RegExp(rec.wakeOnMatch);
    const matched = buf
      .subarray(0, lastNl)
      .toString('utf8')
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l !== '' && re.test(l));
    const updated = { ...rec, matchOffset: from + lastNl + 1 };
    this.writeRecord(updated);
    if (matched.length === 0) return;
    const shown = matched.slice(0, MAX_MATCH_LINES_PER_WAKE).join('\n');
    const more =
      matched.length > MAX_MATCH_LINES_PER_WAKE
        ? prompts.render('watch.match-more', {
            count: String(matched.length - MAX_MATCH_LINES_PER_WAKE),
          })
        : '';
    await this.send(updated, watchMatchMessage(rec, matched.length, shown, more));
  }

  /** Whenever a task's check-in is due while it is still running, ask the owning agent whether it is healthy. */
  private async checkInIfDue(rec: WatchRecord): Promise<void> {
    const now = this.deps.now();
    if (now < this.nextCheckInAt(rec)) return;
    this.writeRecord({ ...rec, lastCheckInAt: now });
    const vars: Record<string, string> = {
      description: rec.description,
      running: formatDuration(now - rec.startedAt),
      lastOutput: this.progressOf(rec).lastLine ?? 'none yet',
      taskId: rec.taskId,
    };
    await this.send(rec, watchCheckInMessage(vars));
  }

  private async send(rec: WatchRecord, message: string): Promise<void> {
    try {
      await this.deps.deliver(rec.chatId, message, rec.restricted);
    } catch (err) {
      this.deps.logger.error(
        { chatId: rec.chatId, taskId: rec.taskId, err },
        'watch: delivery failed',
      );
    }
  }

  private async complete(
    rec: WatchRecord,
    exitCode: number | null,
    signal: string | null,
    note?: string,
  ): Promise<void> {
    // A nonzero exit is a failure; a signal kill or an unknown (restart-lost)
    // status is still just "it stopped running" rather than a reported error.
    const status =
      note !== undefined || (exitCode !== null && exitCode !== 0) ? 'failed' : 'exited';
    const updated: WatchRecord = {
      ...rec,
      status,
      exitCode,
      signal,
      endedAt: this.deps.now(),
    };
    this.writeRecord(updated);
    const summary =
      note !== undefined
        ? note
        : exitCode === 0
          ? 'finished'
          : exitCode !== null
            ? `finished (exit ${exitCode})`
            : signal
              ? `finished (killed by ${signal})`
              : 'finished (exit status unknown — the host restarted while it was running)';
    try {
      await this.deps.deliver(rec.chatId, watchFinishedMessage(rec, summary), rec.restricted);
    } catch (err) {
      this.deps.logger.error(
        { chatId: rec.chatId, taskId: rec.taskId, err },
        'watch: delivery failed',
      );
    }
  }

  /** Stop the resident poll (host shutdown). Persisted records are untouched. */
  dispose(): void {
    this.clearIntervalFn(this.timer);
  }
}
