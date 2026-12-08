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
// Reads `/proc`, so Linux only: elsewhere nothing is scanned and no strays are
// reported.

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
  command: string;
  chatId: string | undefined;
}

async function readText(path: string, encoding: BufferEncoding): Promise<string> {
  try {
    return await readFile(path, encoding);
  } catch {
    // exited between reads, or not ours to read
    return '';
  }
}

async function readProc(root: string, pid: number): Promise<ProcInfo | null> {
  const dir = join(root, String(pid));
  const stat = await readText(join(dir, 'stat'), 'latin1');
  // `pid (comm) S ppid ...` — comm may hold spaces and parens, so split on the LAST ')'.
  const close = stat.lastIndexOf(')');
  const open = stat.indexOf('(');
  if (close < 0 || open < 0) return null;
  const comm = stat.slice(open + 1, close);
  const rest = stat.slice(close + 2).split(' ');
  const ppid = Number(rest[1]);
  const startTicks = Number(rest[19]);
  if (!Number.isInteger(ppid) || !Number.isFinite(startTicks)) return null;
  const prefix = `${CHAT_ENV}=`;
  const chatVar = (await readText(join(dir, 'environ'), 'latin1'))
    .split('\0')
    .find((e) => e.startsWith(prefix));
  const command = (await readText(join(dir, 'cmdline'), 'utf8')).split('\0').join(' ').trim();
  return {
    pid,
    ppid,
    comm,
    startTicks,
    command: (command || comm).slice(0, MAX_COMMAND_CHARS),
    chatId: chatVar === undefined ? undefined : chatVar.slice(prefix.length),
  };
}

/** The process table, or null where there is no `/proc`. */
async function scanTable(root: string): Promise<Map<number, ProcInfo> | null> {
  let names: string[];
  try {
    names = await readdir(root);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  const pids = names.filter((n) => /^\d+$/.test(n)).map(Number);
  const table = new Map<number, ProcInfo>();
  for (let i = 0; i < pids.length; i += READ_BATCH) {
    const batch = await Promise.all(pids.slice(i, i + READ_BATCH).map((p) => readProc(root, p)));
    for (const info of batch) if (info) table.set(info.pid, info);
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
 * What the host has seen of each chat's strays. One scan of the process table
 * covers every chat, so it runs only when a chat could have grown one (a turn
 * ended, a Bash call returned) and then every few seconds while any stray is
 * running, to notice it exit. In memory only: a record of one that ended is the
 * host's own observation of it.
 */
export class StrayProcesses {
  private readonly book = new Map<string, Map<string, Row>>();
  private readonly failures = new Map<string, string>();
  /** Chats that asked for the scan now pending, told if it fails. */
  private readonly asked = new Set<string>();
  private readonly timers = new KeyedTimers<'scan'>();
  private scanning: Promise<void> | null = null;
  private unsupported = false;

  constructor(
    private readonly host: StrayHost,
    private readonly deps: StrayDeps = defaultStrayDeps,
  ) {}

  dispose(): void {
    this.timers.dispose();
  }

  /** The chat may have started something that outlives its command: look soon. */
  note(chatId: string): void {
    if (this.unsupported) return;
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
    const target = found?.strays.get(chatId)?.find((p) => keyOf(p) === itemId);
    if (!found || !target) return false;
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

  /** Every chat's strays that are running right now, with the table and boot time they came from. */
  private async find(): Promise<{
    strays: Map<string, ProcInfo[]>;
    table: Map<number, ProcInfo>;
    boot: number;
  } | null> {
    const table = await scanTable(this.deps.procRoot);
    if (table === null) {
      this.unsupported = true;
      return null;
    }
    const strays = new Map<string, ProcInfo[]>();
    for (const p of table.values()) {
      if (p.chatId === undefined || p.pid === process.pid) continue;
      const parent = table.get(p.ppid);
      if (parent?.chatId === p.chatId) continue; // still inside the chat's own tree
      if (p.ppid === 1 || (parent !== undefined && REAPER_COMMS.has(parent.comm))) {
        strays.set(p.chatId, [...(strays.get(p.chatId) ?? []), p]);
      }
    }
    return { strays, table, boot: await bootTimeMs(this.deps.procRoot) };
  }

  /** Look at the process table now. */
  scan(): Promise<void> {
    this.scanning ??= this.scanOnce().finally(() => {
      this.scanning = null;
    });
    return this.scanning;
  }

  private async scanOnce(): Promise<void> {
    const asked = [...this.asked];
    this.asked.clear();
    let found: Awaited<ReturnType<StrayProcesses['find']>>;
    try {
      found = await this.find();
    } catch (err) {
      const message = (err as Error).message;
      this.host.logger.warn({ err: message }, 'stray processes: scan failed');
      for (const chatId of asked) {
        this.failures.set(chatId, message);
        this.host.changed(chatId);
      }
      return;
    }
    if (found === null) return;
    const cleared = [...this.failures.keys()];
    this.failures.clear();
    const now = this.host.now();
    const touched = new Set<string>(cleared);
    for (const chatId of new Set([...found.strays.keys(), ...this.book.keys()])) {
      if (this.reconcile(chatId, found.strays.get(chatId) ?? [], found.boot, now)) {
        touched.add(chatId);
      }
    }
    for (const chatId of touched) this.host.changed(chatId);
    if ([...this.book.keys()].some((id) => this.liveCount(id) > 0)) {
      this.timers.set('scan', this.deps.rescanMs ?? RESCAN_MS, () => this.scan());
    }
  }

  private reconcile(chatId: string, strays: ProcInfo[], boot: number, now: number): boolean {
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
