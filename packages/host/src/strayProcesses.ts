// Processes a chat started that outlived the command that started them
// (spec/02 § Stray processes). `nohup long-thing &` inside a plain Bash call is
// neither a `patch_watch` task nor a refused `run_in_background`: the shell
// exits, the process is reparented to init and nothing else in Patch knows it
// existed.
//
// The handle is the environment. Every process of a chat's turn inherits
// `PATCH_CHAT_ID` (sdkBackend.ts `buildSdkEnv`), and an environment survives
// reparenting and `setsid`, where a process group or session does not. A stray
// is a process carrying the chat's id whose parent is no longer one of the
// chat's own processes AND it was adopted by init (or a subreaper), which is
// what separates it from the agent process itself, whose parent is the host or
// the durable runner.
//
// Reads `/proc`, so Linux only: where there is none nothing is scanned, and the
// host says so once in its own description (`strayProcesses: 'unsupported'`).

import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { RunningItem } from '@patch/wire';
import { MAX_ENDED_ITEMS } from './chat/running.js';
import { KeyedTimers } from './chat/keyedTimers.js';

const CHAT_ENV = 'PATCH_CHAT_ID';
const CLOCK_TICKS_PER_SEC = 100;
/** Parents that adopt orphans. Anything else (host, runner, a shell) is not an adoption. */
const REAPER_COMMS = new Set(['systemd', 'init', 'tini', 'docker-init', 'dumb-init']);
const MAX_COMMAND_CHARS = 500;
const READ_BATCH = 64;
/** After a turn ends or a Bash call returns: long enough to fold a burst into one scan. */
const SCAN_AFTER_NOTE_MS = 2_000;
/** While a stray runs: the only way to see it exit, since it is not our child. */
const RESCAN_MS = 5_000;

export interface StrayDeps {
  procRoot: string;
  kill: (pid: number, signal: NodeJS.Signals) => void;
  scanAfterNoteMs?: number;
  rescanMs?: number;
}

export const defaultStrayDeps: StrayDeps = {
  procRoot: '/proc',
  kill: (pid, signal) => process.kill(pid, signal),
};

interface ProcInfo {
  pid: number;
  ppid: number;
  comm: string;
  startTicks: number;
}

interface Stray {
  pid: number;
  startTicks: number;
  command: string;
}

async function readText(path: string, encoding: BufferEncoding): Promise<string> {
  try {
    return await readFile(path, encoding);
  } catch {
    // exited between reads, or not ours to read
    return '';
  }
}

async function readStat(root: string, pid: number): Promise<ProcInfo | null> {
  const stat = await readText(join(root, String(pid), 'stat'), 'latin1');
  // `pid (comm) S ppid ...` — comm may hold spaces and parens, so split on the LAST ')'.
  const close = stat.lastIndexOf(')');
  const open = stat.indexOf('(');
  if (close < 0 || open < 0) return null;
  const rest = stat.slice(close + 2).split(' ');
  const ppid = Number(rest[1]);
  const startTicks = Number(rest[19]);
  if (!Number.isInteger(ppid) || !Number.isFinite(startTicks)) return null;
  return { pid, ppid, comm: stat.slice(open + 1, close), startTicks };
}

/** The chat a process belongs to and what it is running; `environ` is read here only, for adopted processes. */
async function readIdentity(
  root: string,
  p: ProcInfo,
): Promise<{ chatId: string; command: string } | null> {
  const dir = join(root, String(p.pid));
  const prefix = `${CHAT_ENV}=`;
  const chatVar = (await readText(join(dir, 'environ'), 'latin1'))
    .split('\0')
    .find((e) => e.startsWith(prefix));
  if (chatVar === undefined) return null;
  const command = (await readText(join(dir, 'cmdline'), 'utf8')).split('\0').join(' ').trim();
  return {
    chatId: chatVar.slice(prefix.length),
    command: (command || p.comm).slice(0, MAX_COMMAND_CHARS),
  };
}

/** Run `fn` over `items` a batch at a time, so a big process table never opens every file at once. */
async function inBatches<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += READ_BATCH) {
    out.push(...(await Promise.all(items.slice(i, i + READ_BATCH).map(fn))));
  }
  return out;
}

async function scanTable(root: string): Promise<Map<number, ProcInfo>> {
  const pids = (await readdir(root)).filter((n) => /^\d+$/.test(n)).map(Number);
  const table = new Map<number, ProcInfo>();
  for (const info of await inBatches(pids, (p) => readStat(root, p))) {
    if (info) table.set(info.pid, info);
  }
  return table;
}

async function bootTimeMs(root: string): Promise<number> {
  const stat = await readFile(join(root, 'stat'), 'utf8');
  const m = /^btime\s+(\d+)/m.exec(stat);
  if (!m) throw new Error(`no btime in ${join(root, 'stat')}`);
  return Number(m[1]) * 1000;
}

function descendants(root: number, table: Map<number, ProcInfo>): number[] {
  const kids = new Map<number, number[]>();
  for (const p of table.values()) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p.pid]);
  const out: number[] = [];
  const queue = [root];
  while (queue.length > 0) {
    for (const k of kids.get(queue.shift() as number) ?? []) {
      if (!out.includes(k)) {
        out.push(k);
        queue.push(k);
      }
    }
  }
  return out;
}

interface Row {
  pid: number;
  startTicks: number;
  command: string;
  startedAt: number;
  endedAt?: number;
}

const keyOf = (r: { pid: number; startTicks: number }): string => `${r.pid}:${r.startTicks}`;

export interface StrayHost {
  /** The list a chat shows changed. */
  changed(chatId: string): void;
  now(): number;
  logger: Logger;
}

/**
 * What the host has seen of each chat's strays. A full scan of the process
 * table finds every chat's strays; it runs when the host starts and when a chat
 * could have started one (a turn ended, a Bash call returned). While any stray
 * runs, a cheap recheck of just those pids notices one exit, because the host
 * cannot be told that a process it did not start has ended. In memory only: a
 * record of one that ended is the host's own observation of it.
 */
export class StrayProcesses {
  private readonly book = new Map<string, Map<string, Row>>();
  private readonly failures = new Map<string, string>();
  /** Chats that asked for the scan now pending, told if it fails. */
  private readonly asked = new Set<string>();
  private readonly timers = new KeyedTimers<'scan' | 'recheck'>();
  private scanning: Promise<void> | null = null;
  /** Scans and rechecks run one at a time: a recheck's older snapshot must never land after a scan's. */
  private serial: Promise<void> = Promise.resolve();
  private bootMs: number | undefined;
  /** Whether this host has a process table to read; false is the host's own fact, not a problem in a chat. */
  readonly supported: boolean;

  constructor(
    private readonly host: StrayHost,
    private readonly deps: StrayDeps = defaultStrayDeps,
  ) {
    this.supported = existsSync(deps.procRoot);
  }

  dispose(): void {
    this.timers.dispose();
  }

  /** The chat may have started something that outlives its command: look soon. */
  note(chatId: string): void {
    if (!this.supported) return;
    this.asked.add(chatId);
    if (!this.timers.has('scan')) {
      this.timers.set('scan', this.deps.scanAfterNoteMs ?? SCAN_AFTER_NOTE_MS, () => this.scan());
    }
  }

  liveCount(chatId: string): number {
    let n = 0;
    for (const r of this.book.get(chatId)?.values() ?? []) if (r.endedAt === undefined) n += 1;
    return n;
  }

  items(chatId: string): RunningItem[] {
    return [...(this.book.get(chatId)?.values() ?? [])].map((r) => ({
      kind: 'process',
      id: keyOf(r),
      label: r.command,
      status: r.endedAt === undefined ? 'running' : 'done',
      startedAt: r.startedAt,
      canStop: r.endedAt === undefined,
      ...(r.endedAt !== undefined ? { endedAt: r.endedAt } : {}),
      pid: r.pid,
      command: r.command,
    }));
  }

  problems(chatId: string): string | undefined {
    return this.failures.get(chatId);
  }

  /** Stop one running stray and everything it started. False when it is not (or no longer) one of the chat's. */
  async stop(chatId: string, itemId: string): Promise<boolean> {
    const found = await this.find();
    const target = found.strays.get(chatId)?.find((p) => keyOf(p) === itemId);
    if (!target) return false;
    for (const child of descendants(target.pid, found.table).reverse()) this.signal(child);
    this.signal(target.pid);
    await this.scan();
    return true;
  }

  private signal(pid: number): void {
    try {
      this.deps.kill(pid, 'SIGTERM');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
    }
  }

  private async boot(): Promise<number> {
    this.bootMs ??= await bootTimeMs(this.deps.procRoot);
    return this.bootMs;
  }

  /**
   * Every chat's strays running right now, with the table they came from. Only
   * processes adopted by a reaper can be strays, so `environ` is read for
   * those alone: the cost follows the orphans on the host, not every process.
   */
  private async find(): Promise<{
    strays: Map<string, (Stray & ProcInfo)[]>;
    table: Map<number, ProcInfo>;
  }> {
    const table = await scanTable(this.deps.procRoot);
    const adopted = [...table.values()].filter((p) => {
      if (p.pid === process.pid) return false;
      const parent = table.get(p.ppid);
      return p.ppid === 1 || (parent !== undefined && REAPER_COMMS.has(parent.comm));
    });
    const strays = new Map<string, (Stray & ProcInfo)[]>();
    const identities = await inBatches(adopted, (p) => readIdentity(this.deps.procRoot, p));
    adopted.forEach((p, i) => {
      const id = identities[i];
      if (id)
        strays.set(id.chatId, [...(strays.get(id.chatId) ?? []), { ...p, command: id.command }]);
    });
    return { strays, table };
  }

  /** Look at the whole process table now. */
  scan(): Promise<void> {
    if (!this.supported) return Promise.resolve();
    this.scanning ??= this.enqueue(() => this.scanOnce()).finally(() => {
      this.scanning = null;
    });
    return this.scanning;
  }

  private enqueue(fn: () => Promise<void>): Promise<void> {
    const done = this.serial.then(fn);
    this.serial = done;
    return done;
  }

  private async scanOnce(): Promise<void> {
    const asked = [...this.asked];
    this.asked.clear();
    try {
      const { strays } = await this.find();
      this.apply(strays, await this.boot());
    } catch (err) {
      const message = (err as Error).message;
      this.host.logger.warn({ err: message }, 'stray processes: scan failed');
      for (const chatId of asked) {
        this.failures.set(chatId, message);
        this.host.changed(chatId);
      }
    }
  }

  /** Is each stray still running? Reads one file per known stray, so it costs what the strays do. */
  private async recheck(): Promise<void> {
    try {
      const live = new Map<string, Stray[]>();
      for (const [chatId, book] of this.book) {
        const running = [...book.values()].filter((r) => r.endedAt === undefined);
        const stats = await inBatches(running, (r) => readStat(this.deps.procRoot, r.pid));
        live.set(
          chatId,
          running.filter((r, i) => stats[i]?.startTicks === r.startTicks),
        );
      }
      this.apply(live, await this.boot());
    } catch (err) {
      this.host.logger.warn({ err: (err as Error).message }, 'stray processes: recheck failed');
    }
  }

  private apply(found: Map<string, Stray[]>, boot: number): void {
    const cleared = [...this.failures.keys()];
    this.failures.clear();
    const now = this.host.now();
    const touched = new Set<string>(cleared);
    for (const chatId of new Set([...found.keys(), ...this.book.keys()])) {
      if (this.reconcile(chatId, found.get(chatId) ?? [], boot, now)) touched.add(chatId);
    }
    for (const chatId of touched) this.host.changed(chatId);
    if ([...this.book.keys()].some((id) => this.liveCount(id) > 0)) {
      this.timers.set(
        'recheck',
        this.deps.rescanMs ?? RESCAN_MS,
        () => void this.enqueue(() => this.recheck()),
      );
    }
  }

  private reconcile(chatId: string, strays: Stray[], boot: number, now: number): boolean {
    const book = this.book.get(chatId) ?? new Map<string, Row>();
    let changed = false;
    const live = new Set<string>();
    for (const p of strays) {
      const key = keyOf(p);
      live.add(key);
      const have = book.get(key);
      if (have && have.endedAt === undefined) continue;
      book.set(key, {
        pid: p.pid,
        startTicks: p.startTicks,
        command: p.command,
        startedAt: Math.round(boot + (p.startTicks / CLOCK_TICKS_PER_SEC) * 1000),
      });
      changed = true;
    }
    for (const [key, row] of book) {
      if (row.endedAt === undefined && !live.has(key)) {
        book.set(key, { ...row, endedAt: now });
        changed = true;
      }
    }
    const ended = [...book.entries()]
      .filter(([, r]) => r.endedAt !== undefined)
      .sort((a, b) => (b[1].endedAt ?? 0) - (a[1].endedAt ?? 0));
    for (const [key] of ended.slice(MAX_ENDED_ITEMS)) book.delete(key);
    if (book.size === 0) this.book.delete(chatId);
    else this.book.set(chatId, book);
    return changed;
  }
}
