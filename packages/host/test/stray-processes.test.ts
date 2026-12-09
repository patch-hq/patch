import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { StrayProcesses, type StrayDeps } from '../src/strayProcesses.js';

// spec/02 § Stray processes — a fixture /proc: the scan reads real file
// shapes (`stat`, `environ`, `cmdline`) so the parsing is the production path.

let root: string;
let now: number;
const killed: Array<[number, string]> = [];
const changed: string[] = [];

function addProc(
  pid: number,
  o: { ppid: number; comm: string; chat?: string; cmd?: string; startTicks?: number },
): void {
  const dir = join(root, String(pid));
  mkdirSync(dir, { recursive: true });
  const fields = Array.from({ length: 30 }, () => '0');
  fields[0] = 'S';
  fields[1] = String(o.ppid);
  fields[19] = String(o.startTicks ?? 1000);
  writeFileSync(join(dir, 'stat'), `${pid} (${o.comm}) ${fields.join(' ')}`);
  writeFileSync(join(dir, 'environ'), o.chat ? `HOME=/x\0PATCH_CHAT_ID=${o.chat}\0` : 'HOME=/x\0');
  writeFileSync(join(dir, 'cmdline'), (o.cmd ?? o.comm).split(' ').join('\0') + '\0');
}

const deps = (over: Partial<StrayDeps> = {}): StrayDeps => ({
  procRoot: root,
  kill: (pid, sig) => void killed.push([pid, sig]),
  scanAfterNoteMs: 5,
  rescanMs: 5,
  ...over,
});

const made: StrayProcesses[] = [];
const strays = (d: StrayDeps = deps()) => {
  const s = new StrayProcesses(
    {
      changed: (chatId) => void changed.push(chatId),
      now: () => now,
      logger: pino({ level: 'silent' }),
    },
    d,
  );
  made.push(s);
  return s;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fake-proc-'));
  writeFileSync(join(root, 'stat'), 'cpu 1 2 3\nbtime 1000\n');
  now = 5_000_000;
  killed.length = 0;
  changed.length = 0;
  addProc(1, { ppid: 0, comm: 'systemd' });
  addProc(50, { ppid: 40, comm: 'node' }); // the host
  addProc(100, { ppid: 50, comm: 'claude', chat: 'c1' }); // the agent: parent is the host
  addProc(101, { ppid: 100, comm: 'mcp', chat: 'c1' }); // its MCP server
  addProc(102, { ppid: 100, comm: 'bash', chat: 'c1' }); // a running foreground command
  addProc(103, { ppid: 102, comm: 'sleep', chat: 'c1' }); // its child
});
afterEach(() => {
  for (const s of made.splice(0)) s.dispose();
  rmSync(root, { recursive: true, force: true });
});

describe('StrayProcesses', () => {
  it('reports nothing while every process is inside the chat tree', async () => {
    const s = strays();
    await s.scan();
    expect(s.items('c1')).toEqual([]);
    expect(changed).toEqual([]);
  });

  it('lists a process adopted by init after its shell exited, with command and start time', async () => {
    addProc(200, {
      ppid: 1,
      comm: 'node',
      chat: 'c1',
      cmd: 'node long-run.js --flag',
      startTicks: 6000,
    });
    const s = strays();
    await s.scan();
    expect(s.items('c1')).toEqual([
      {
        kind: 'process',
        id: '200:6000',
        label: 'node long-run.js --flag',
        status: 'running',
        startedAt: 1_060_000,
        canStop: true,
        pid: 200,
        command: 'node long-run.js --flag',
      },
    ]);
    expect(s.liveCount('c1')).toBe(1);
    expect(changed).toEqual(['c1']);
  });

  it('also catches one adopted by a systemd --user subreaper', async () => {
    addProc(60, { ppid: 1, comm: 'systemd' });
    addProc(201, { ppid: 60, comm: 'python3', chat: 'c1' });
    const s = strays();
    await s.scan();
    expect(s.items('c1').map((i) => i.kind === 'process' && i.pid)).toEqual([201]);
  });

  it('keeps each stray with its own chat, and ignores processes carrying no chat id', async () => {
    addProc(202, { ppid: 1, comm: 'a', chat: 'other' });
    addProc(203, { ppid: 1, comm: 'b' });
    const s = strays();
    await s.scan();
    expect(s.items('c1')).toEqual([]);
    expect(s.items('other')).toHaveLength(1);
  });

  it('says nothing again while nothing moved, and keeps a stray after it exits as ended', async () => {
    addProc(200, { ppid: 1, comm: 'node', chat: 'c1' });
    const s = strays();
    await s.scan();
    await s.scan();
    expect(changed).toEqual(['c1']);
    rmSync(join(root, '200'), { recursive: true });
    now += 1234;
    await s.scan();
    expect(changed).toEqual(['c1', 'c1']);
    expect(s.items('c1')).toEqual([
      expect.objectContaining({ status: 'done', canStop: false, endedAt: now }),
    ]);
    expect(s.liveCount('c1')).toBe(0);
  });

  it('a reused pid is a new process, not the old one resurrected', async () => {
    addProc(200, { ppid: 1, comm: 'node', chat: 'c1', startTicks: 1000 });
    const s = strays();
    await s.scan();
    addProc(200, { ppid: 1, comm: 'node', chat: 'c1', startTicks: 9000 });
    await s.scan();
    expect(
      s
        .items('c1')
        .map((i) => i.status)
        .sort(),
    ).toEqual(['done', 'running']);
  });

  it('keeps only the most recent ended strays', async () => {
    const s = strays();
    for (let i = 0; i < 14; i += 1) {
      addProc(300 + i, { ppid: 1, comm: 'x', chat: 'c1', startTicks: 2000 + i });
      await s.scan();
      rmSync(join(root, String(300 + i)), { recursive: true });
      now += 1;
      await s.scan();
    }
    expect(s.items('c1')).toHaveLength(10);
  });

  it('stop signals the stray and its descendants, and refuses what is not a stray of that chat', async () => {
    addProc(200, { ppid: 1, comm: 'sh', chat: 'c1', startTicks: 7000 });
    addProc(210, { ppid: 200, comm: 'worker', chat: 'c1' });
    const s = strays();
    expect(await s.stop('c1', '100:1000')).toBe(false); // the agent itself
    expect(await s.stop('c1', '999:1')).toBe(false);
    expect(await s.stop('other', '200:7000')).toBe(false);
    expect(killed).toEqual([]);
    expect(await s.stop('c1', '200:7000')).toBe(true);
    expect(killed).toEqual([
      [210, 'SIGTERM'],
      [200, 'SIGTERM'],
    ]);
  });

  it('scans only after a note, then keeps looking while a stray runs and stops when none do', async () => {
    addProc(200, { ppid: 1, comm: 'node', chat: 'c1' });
    const s = strays();
    await new Promise((r) => setTimeout(r, 30));
    expect(s.items('c1')).toEqual([]);
    s.note('c1');
    await vi.waitFor(() => expect(s.liveCount('c1')).toBe(1));
    rmSync(join(root, '200'), { recursive: true });
    await vi.waitFor(() => expect(s.liveCount('c1')).toBe(0));
    const seen = changed.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(changed.length).toBe(seen);
    s.dispose();
  });

  it('reports a failed scan on the chats that asked, not as an empty list', async () => {
    const s = strays();
    rmSync(join(root, 'stat'));
    s.note('c1');
    await vi.waitFor(() => expect(s.problems('c1')).toMatch(/btime|ENOENT/));
    expect(changed).toContain('c1');
    s.dispose();
  });

  it('where there is no /proc it is unsupported, and nothing is scanned or reported on a chat', async () => {
    const s = strays(deps({ procRoot: join(root, 'missing') }));
    expect(s.supported).toBe(false);
    s.note('c1');
    await s.scan();
    expect(s.items('c1')).toEqual([]);
    expect(s.problems('c1')).toBeUndefined();
    expect(changed).toEqual([]);
  });

  it('while a stray runs, rechecks only that stray rather than the whole table', async () => {
    addProc(200, { ppid: 1, comm: 'node', chat: 'c1' });
    const s = strays();
    await s.scan();
    rmSync(join(root, '200'), { recursive: true });
    await vi.waitFor(() => expect(s.liveCount('c1')).toBe(0));
    addProc(201, { ppid: 1, comm: 'node', chat: 'c1', startTicks: 2000 });
    await new Promise((r) => setTimeout(r, 30));
    expect(s.items('c1')).toHaveLength(1);
  });
});
