// `patch_watch`'s durable background-execution primitive (watch.ts). No prior
// coverage existed for `WatchScheduler` itself — only its wire shape via
// mcp-tools.test.ts's `listTools` gate — so the two guarantees the host's
// own commit message claims (survives a restart; delivers completion from
// OUTSIDE the watched process's own tree) were asserted but never verified.
// These run against the REAL `spawn`/process table (same choice
// backgroundTaskStats.test.ts makes for the same reason: a mocked child
// process can't prove a real pid/pgid was actually held, signalled, or
// re-discovered).

import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { editPrompts, resetPrompts } from './helpers/promptEdits.js';
import { WatchScheduler, readProgress, WATCH_OUTPUT_MAX_BYTES } from '../src/watch.js';
import type { WatchLaunch } from '../src/watchConfinement.js';

const silent = pino({ level: 'silent' });

function plainLaunch(_chatId: string, command: string, cwd: string): WatchLaunch {
  return { argv: ['sh', '-c', command], cwd };
}

function makeDeps(overrides: Partial<Parameters<typeof mkScheduler>[0]> = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'patch-watch-')));
  const delivered: { chatId: string; message: string }[] = [];
  // Every chat `dirForChat` has ever been asked about — the resident poll's
  // `allChatIds()` needs to see a chat to scan it, and this test never wants
  // to hand-maintain that list alongside every `start()` call.
  const seenChatIds = new Set<string>();
  return {
    home,
    delivered,
    deliver: (chatId: string, message: string) => {
      delivered.push({ chatId, message });
    },
    dirForChat: (chatId: string) => {
      seenChatIds.add(chatId);
      const dir = join(home, chatId);
      mkdirSync(dir, { recursive: true });
      return dir;
    },
    chatEnv: (chatId: string, restricted: boolean) => ({
      PATCH_CHAT_ID: chatId,
      PATCH_CHAT_BEARER: `chat.${chatId}.${restricted ? 'restricted' : 'mac'}`,
    }),
    allChatIds: () => [...seenChatIds],
    confine: plainLaunch,
    now: () => Date.now(),
    logger: silent,
    pollMs: 25,
    ...overrides,
  };
}

function mkScheduler(deps: ReturnType<typeof makeDeps>): WatchScheduler {
  return new WatchScheduler(deps);
}

async function flushUntil(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('flushUntil: condition never became true');
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe('WatchScheduler.start — spawn failure', () => {
  it('throws, leaves an error listener on the child (an unhandled "error" would crash the host) and removes the empty output file', () => {
    const child = new EventEmitter() as EventEmitter & { pid?: number };
    const deps = makeDeps({ spawnFn: (() => child) as never });
    const s = mkScheduler(deps);
    expect(() =>
      s.start({
        chatId: 'c1',
        command: 'true',
        description: 'd',
        timeoutSec: 600,
        cwd: '/nonexistent-dir',
      }),
    ).toThrow(/failed to spawn/);
    expect(child.listenerCount('error')).toBeGreaterThan(0);
    expect(() => child.emit('error', new Error('spawn /bin/sh ENOENT'))).not.toThrow();
    expect(readdirSync(join(deps.home, 'c1')).filter((n) => n.endsWith('.output'))).toEqual([]);
  });
});

describe('WatchScheduler.start', () => {
  it('spawns a real detached process and persists a running record with a real pid', () => {
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      const rec = scheduler.start({
        chatId: 'c1',
        command: 'sleep 5',
        description: 'a slow sleep',
        timeoutSec: 600,
        cwd: deps.home,
      });
      expect(rec.status).toBe('running');
      expect(rec.pid).toBeGreaterThan(0);
      expect(scheduler.list('c1')).toEqual([rec]);
    } finally {
      scheduler.stop('c1', scheduler.list('c1')[0]!.taskId);
      scheduler.dispose();
    }
  });

  it("writes the command's combined stdout+stderr to the output file", async () => {
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      const rec = scheduler.start({
        chatId: 'c1',
        command: 'echo hello-watch; echo to-stderr 1>&2',
        description: 'echo test',
        timeoutSec: 600,
        cwd: deps.home,
      });
      await flushUntil(() => scheduler.list('c1')[0]?.status !== 'running');
      const out = scheduler.output('c1', rec.taskId);
      expect(out).toContain('hello-watch');
      expect(out).toContain('to-stderr');
    } finally {
      scheduler.dispose();
    }
  });

  it('reads only the end of a very large output, and says what it left out', async () => {
    // A long-running watch can write gigabytes. Reading all of it into one
    // string stalls (or kills) the host every chat shares.
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      const rec = scheduler.start({
        chatId: 'c1',
        // ~3 MB of numbered lines.
        command: `awk 'BEGIN{for(i=0;i<30000;i++) printf "line-%06d %0100d\\n", i, 0}'`,
        description: 'noisy',
        timeoutSec: 600,
        cwd: deps.home,
      });
      await flushUntil(() => scheduler.list('c1')[0]?.status !== 'running', 30_000);
      const all = scheduler.output('c1', rec.taskId);
      expect(Buffer.byteLength(all)).toBeLessThan(WATCH_OUTPUT_MAX_BYTES + 1024);
      const lines = all.split('\n');
      expect(lines[0]).toMatch(
        /^\[earlier output not shown: the last .* of .* is below; the whole output is in /,
      );
      // The cut falls on a line boundary and the end of the output is intact.
      expect(lines[1]).toMatch(/^line-\d{6} 0{100}$/);
      expect(all.trimEnd().split('\n').at(-1)).toMatch(/^line-029999 /);
      // A tail comes off the same bounded read.
      expect(scheduler.output('c1', rec.taskId, 2)).toMatch(/^line-029998 0+\nline-029999 0+$/);
    } finally {
      scheduler.dispose();
    }
  }, 40_000);

  it('returns nothing for tail=0 and only the last lines for a positive tail', async () => {
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      const rec = scheduler.start({
        chatId: 'c1',
        command: 'printf "l1\\nl2\\nl3\\n"',
        description: 'three lines',
        timeoutSec: 600,
        cwd: deps.home,
      });
      await flushUntil(() => scheduler.list('c1')[0]?.status !== 'running');
      expect(scheduler.output('c1', rec.taskId, 2)).toBe('l2\nl3');
      expect(scheduler.output('c1', rec.taskId, 0)).toBe('');
    } finally {
      scheduler.dispose();
    }
  });
});

describe('WatchScheduler resident poll — completion delivered from OUTSIDE the watched process', () => {
  it('notices a real process exit and delivers a [watch]-prefixed completion into its chat', async () => {
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      const rec = scheduler.start({
        chatId: 'c-complete',
        command: 'sleep 0.05',
        description: 'quick sleep',
        timeoutSec: 600,
        cwd: deps.home,
      });
      // The poll is resident on the scheduler, not inside the watched command's
      // own tree — nothing in this test calls `deliver` directly.
      await flushUntil(() => deps.delivered.length > 0);
      expect(deps.delivered[0]!.chatId).toBe('c-complete');
      expect(deps.delivered[0]!.message).toMatch(/^\[watch\]/);
      expect(deps.delivered[0]!.message).toMatch(/finished/);
      const after = scheduler.list('c-complete').find((r) => r.taskId === rec.taskId);
      expect(after?.status).toBe('exited');
      expect(after?.exitCode).toBe(0);
      expect(after?.endedAt).toBeDefined();
    } finally {
      scheduler.dispose();
    }
  });

  it('reports a nonzero exit as failed, not exited, and says so in the delivered message', async () => {
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      scheduler.start({
        chatId: 'c-fail',
        command: 'exit 3',
        description: 'a failing command',
        timeoutSec: 600,
        cwd: deps.home,
      });
      await flushUntil(() => deps.delivered.length > 0);
      expect(deps.delivered[0]!.message).toMatch(/exit 3/);
      expect(scheduler.list('c-fail')[0]?.status).toBe('failed');
      expect(scheduler.list('c-fail')[0]?.exitCode).toBe(3);
    } finally {
      scheduler.dispose();
    }
  });
});

describe('WatchScheduler — stop during a poll tick', () => {
  it('a watch stopped while the poller is mid-tick stays stopped and raises no restart notice', async () => {
    const depsA = makeDeps();
    const schedulerA = mkScheduler(depsA);
    const rec = schedulerA.start({
      chatId: 'c-stop-race',
      command: 'echo ALERT; sleep 30',
      description: 'stopped mid-tick',
      wakeOnMatch: 'ALERT',
      timeoutSec: 600,
      cwd: depsA.home,
    });
    schedulerA.dispose(); // host "restarts": no live handle for B
    let schedulerB: ReturnType<typeof mkScheduler> | undefined;
    const depsB = makeDeps({
      home: depsA.home,
      dirForChat: depsA.dirForChat,
      allChatIds: () => ['c-stop-race'],
      // The wakeOnMatch delivery yields mid-tick; stop the watch inside it.
      deliver: async (chatId: string, message: string) => {
        depsB.delivered.push({ chatId, message });
        if (message.includes('ALERT')) schedulerB!.stop('c-stop-race', rec.taskId);
        await new Promise((r) => setTimeout(r, 100)); // let the killed process die
      },
    });
    schedulerB = mkScheduler(depsB);
    try {
      await flushUntil(() => depsB.delivered.length > 0);
      await new Promise((r) => setTimeout(r, 200));
      expect(schedulerB.list('c-stop-race')[0]?.status).toBe('stopped');
      expect(schedulerB.list('c-stop-race')[0]?.killed).toBeUndefined();
      expect(depsB.delivered.some((d) => /killed|host restarted/.test(d.message))).toBe(false);
    } finally {
      schedulerB.dispose();
    }
  });
});

describe('WatchScheduler — a check-in falling due during a wakeOnMatch turn', () => {
  it('does not write the pre-turn record back over a watch the agent stopped during that turn', async () => {
    let clock = Date.now();
    let scheduler: ReturnType<typeof mkScheduler> | undefined;
    let taskId = '';
    const deps = makeDeps({
      now: () => clock,
      // The agent's turn for the match: it stops the watch, and the turn runs
      // long enough for the hourly check-in to fall due.
      deliver: async (chatId: string, message: string) => {
        deps.delivered.push({ chatId, message });
        if (message.includes('ALERT')) {
          scheduler!.stop('c-checkin-race', taskId);
          clock += 2 * 3600 * 1000;
          await new Promise((r) => setTimeout(r, 100));
        }
      },
    });
    scheduler = mkScheduler(deps);
    taskId = scheduler.start({
      chatId: 'c-checkin-race',
      command: 'echo ALERT; sleep 30',
      description: 'stopped during its own match turn',
      wakeOnMatch: 'ALERT',
      checkInSec: 3600,
      timeoutSec: 100_000,
      cwd: deps.home,
    }).taskId;
    try {
      await flushUntil(() => deps.delivered.length > 0);
      await new Promise((r) => setTimeout(r, 300));
      expect(scheduler.list('c-checkin-race')[0]?.status).toBe('stopped');
      expect(deps.delivered.map((d: { message: string }) => d.message)).toHaveLength(1);
    } finally {
      scheduler.dispose();
    }
  });
});

describe('WatchScheduler — survives a host restart', () => {
  it('a fresh scheduler re-attaches to a still-alive pid from disk with no live handle at all', async () => {
    const depsA = makeDeps();
    const schedulerA = mkScheduler(depsA);
    let rec;
    try {
      rec = schedulerA.start({
        chatId: 'c-restart',
        command: 'sleep 5',
        description: 'outlives the host',
        timeoutSec: 600,
        cwd: depsA.home,
      });
    } finally {
      // Simulate the host process dying: dispose the poll but leave the
      // child running (a real restart never gets to kill its children either).
      schedulerA.dispose();
    }

    // A brand-new scheduler, same dirs, holding NO live ChildProcess handle for
    // this task — exactly a fresh host's state after a restart.
    const depsB = makeDeps({
      home: depsA.home,
      dirForChat: depsA.dirForChat,
      allChatIds: () => ['c-restart'],
    });
    const schedulerB = mkScheduler(depsB);
    try {
      schedulerB.loadAll(); // logs only — nothing to arm, per the class comment
      expect(schedulerB.list('c-restart')[0]?.status).toBe('running');
      // The host restart killed it: no exit sidecar was written. B marks it killed and does NOT re-run it.
      process.kill(-rec.pid, 'SIGKILL');
      await flushUntil(() => depsB.delivered.length > 0);
      expect(depsB.delivered[0]!.message).toMatch(
        /^\[watch\].*killed because the host restarted.*NOT been re-run/s,
      );
      const after = schedulerB.list('c-restart')[0];
      expect(after?.status).toBe('failed');
      expect(after?.killed).toBe(true);
      expect(after?.pid).toBe(rec.pid);
    } finally {
      schedulerB.dispose();
    }
  });
});

describe('WatchScheduler — work that finishes or keeps talking across a restart', () => {
  it('a task that finishes while no host is attached is delivered by the next host with its real exit code and output', async () => {
    const depsA = makeDeps();
    const a = mkScheduler(depsA);
    a.start({
      chatId: 'c-done-down',
      command: 'sleep 0.3; echo built; exit 3',
      description: 'ends while the host is down',
      timeoutSec: 600,
      cwd: depsA.home,
    });
    a.dispose(); // the host goes away; the task keeps running
    await new Promise((r) => setTimeout(r, 800)); // ...and finishes with nobody attached
    const depsB = makeDeps({
      home: depsA.home,
      dirForChat: depsA.dirForChat,
      allChatIds: () => ['c-done-down'],
    });
    const b = mkScheduler(depsB);
    try {
      b.loadAll();
      await flushUntil(() => depsB.delivered.length > 0);
      expect(depsB.delivered).toHaveLength(1);
      expect(depsB.delivered[0]!.message).toMatch(/ends while the host is down/);
      expect(depsB.delivered[0]!.message).toMatch(/exit(ed)?[^\n]*3|code 3|status 3/i);
      expect(depsB.delivered[0]!.message).not.toMatch(/killed|host restarted/);
      expect(b.list('c-done-down')[0]?.exitCode).toBe(3);
      expect(b.output('c-done-down', b.list('c-done-down')[0]!.taskId, 10)).toContain('built');
    } finally {
      b.dispose();
    }
  });

  it('a task still running when the next host starts completes normally under it, and a wakeOnMatch line printed while no host was attached is delivered once', async () => {
    const depsA = makeDeps();
    const a = mkScheduler(depsA);
    const rec = a.start({
      chatId: 'c-live-across',
      command: 'echo first-ALERT; sleep 0.6; echo second-ALERT; sleep 0.4',
      description: 'monitor',
      timeoutSec: 600,
      cwd: depsA.home,
      wakeOnMatch: 'ALERT',
    });
    a.dispose();
    const depsB = makeDeps({
      home: depsA.home,
      dirForChat: depsA.dirForChat,
      allChatIds: () => ['c-live-across'],
    });
    const b = mkScheduler(depsB);
    try {
      b.loadAll();
      await flushUntil(
        () =>
          depsB.delivered.some((d) => /second-ALERT/.test(d.message)) &&
          b.list('c-live-across')[0]?.status !== 'running',
        4000,
      );
      const msgs = depsB.delivered.map((d) => d.message);
      const matches = msgs.filter((m) => /printed a line matching/.test(m));
      expect(matches.filter((m) => /first-ALERT/.test(m))).toHaveLength(1);
      expect(matches.filter((m) => /second-ALERT/.test(m))).toHaveLength(1);
      expect(msgs.filter((m) => /finished/.test(m))).toHaveLength(1);
      expect(msgs.some((m) => /killed|host restarted/.test(m))).toBe(false);
      expect(b.list('c-live-across')[0]?.taskId).toBe(rec.taskId);
      expect(b.list('c-live-across')[0]?.exitCode).toBe(0);
    } finally {
      b.dispose();
    }
  });
});

describe('WatchScheduler — records written by another version', () => {
  it('still loads a record carrying a field this version does not know', () => {
    const deps = makeDeps();
    const a = mkScheduler(deps);
    const rec = a.start({
      chatId: 'c-unknown',
      command: 'sleep 5',
      description: 'newer record',
      timeoutSec: 600,
      cwd: deps.home,
    });
    a.dispose();
    const dir = join(deps.dirForChat('c-unknown'), 'watch');
    const file = join(dir, readdirSync(dir).find((f) => f.endsWith('.json'))!);
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...raw, someFutureField: 1 }), 'utf8');
    const b = mkScheduler(deps);
    try {
      expect(b.list('c-unknown')).toHaveLength(1);
      expect(b.list('c-unknown')[0]?.taskId).toBe(rec.taskId);
    } finally {
      b.dispose();
      try {
        process.kill(-rec.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  });
});

describe('WatchScheduler.stop', () => {
  it('kills the whole process group and marks the record stopped WITHOUT delivering', async () => {
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      const rec = scheduler.start({
        chatId: 'c-stop',
        command: 'sleep 5',
        description: 'to be killed',
        timeoutSec: 600,
        cwd: deps.home,
      });
      const stopped = scheduler.stop('c-stop', rec.taskId);
      expect(stopped).toBe(true);
      expect(scheduler.list('c-stop')[0]?.status).toBe('stopped');
      // The caller already knows synchronously that it stopped the task — a
      // stop must not also announce a completion.
      await new Promise((r) => setTimeout(r, 80));
      expect(deps.delivered).toEqual([]);
    } finally {
      scheduler.dispose();
    }
  });

  it('is idempotent — stopping an already-ended task answers false, not an error', () => {
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      const rec = scheduler.start({
        chatId: 'c-stop2',
        command: 'exit 0',
        description: 'short-lived',
        timeoutSec: 600,
        cwd: deps.home,
      });
      scheduler.stop('c-stop2', rec.taskId);
      expect(scheduler.stop('c-stop2', rec.taskId)).toBe(false);
    } finally {
      scheduler.dispose();
    }
  });

  it('never signals a recorded pid that is no longer the task (the OS may have reused it)', () => {
    const deps = makeDeps();
    const first = mkScheduler(deps);
    const second = mkScheduler({ ...deps, isAlive: () => false });
    const kill = vi.spyOn(process, 'kill');
    try {
      const rec = first.start({
        chatId: 'c-reuse',
        command: 'sleep 5',
        description: 'pid since reused',
        timeoutSec: 600,
        cwd: deps.home,
      });
      kill.mockClear();
      expect(second.stop('c-reuse', rec.taskId)).toBe(true);
      expect(kill).not.toHaveBeenCalled();
      expect(second.list('c-reuse')[0]?.status).toBe('stopped');
      kill.mockRestore();
      first.stop('c-reuse', rec.taskId);
    } finally {
      kill.mockRestore();
      first.dispose();
      second.dispose();
    }
  });

  it('answers false for a task id that was never started', () => {
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      expect(scheduler.stop('c-nope', 'no-such-task')).toBe(false);
    } finally {
      scheduler.dispose();
    }
  });
});

describe('WatchScheduler.list / count', () => {
  it('scopes tasks per chat and is empty for a chat that never watched anything', () => {
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      scheduler.start({
        chatId: 'c-a',
        command: 'sleep 5',
        description: 'a',
        timeoutSec: 600,
        cwd: deps.home,
      });
      expect(scheduler.list('c-a')).toHaveLength(1);
      expect(scheduler.list('c-b')).toEqual([]);
    } finally {
      scheduler.dispose();
    }
  });

  it('count() reflects only RUNNING tasks, immediately and after they end', async () => {
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      scheduler.start({
        chatId: 'c-count',
        command: 'sleep 5',
        description: 'a',
        timeoutSec: 600,
        cwd: deps.home,
      });
      const rec2 = scheduler.start({
        chatId: 'c-count',
        command: 'sleep 0.05',
        description: 'b',
        timeoutSec: 600,
        cwd: deps.home,
      });
      expect(scheduler.count('c-count')).toBe(2);
      await flushUntil(
        () => scheduler.list('c-count').find((r) => r.taskId === rec2.taskId)?.status !== 'running',
      );
      expect(scheduler.count('c-count')).toBe(1);
    } finally {
      scheduler.dispose();
    }
  });
});

describe('WatchScheduler — timeout, progress and stall nudge', () => {
  it('kills a task that outlives its timeoutSec and tells the chat it timed out', async () => {
    let t = 1_000_000;
    const deps = makeDeps({ now: () => t });
    const scheduler = mkScheduler(deps);
    try {
      const rec = scheduler.start({
        chatId: 'c-to',
        command: 'sleep 30',
        description: 'runaway',
        timeoutSec: 60,
        cwd: deps.home,
      });
      t += 61_000;
      await flushUntil(() => deps.delivered.length > 0);
      const after = scheduler.list('c-to')[0]!;
      expect(after.status).toBe('failed');
      expect(after.timedOut).toBe(true);
      expect(deps.delivered[0]!.message).toMatch(/timed out after 1m and was killed/);
      // SIGKILL is delivered asynchronously and the pid lingers until the child is reaped.
      await flushUntil(() => {
        try {
          process.kill(rec.pid, 0);
          return false;
        } catch {
          return true;
        }
      }, 5000);
    } finally {
      scheduler.dispose();
    }
  });

  it('readProgress returns the last non-empty line and its write time', () => {
    const deps = makeDeps();
    const f = join(deps.home, 'out.txt');
    writeFileSync(f, 'one\nstep 2 of 9\n\n');
    const p = readProgress(f);
    expect(p.lastLine).toBe('step 2 of 9');
    expect(p.lastOutputAt).toBeGreaterThan(0);
    expect(readProgress(join(deps.home, 'missing'))).toEqual({});
  });

  it("keeps each watch's last line from the tick, tells the list when it moves, and reads a finished one fresh", async () => {
    const changes: Array<{ chatId: string; quiet?: boolean }> = [];
    const deps = makeDeps({
      onChange: (chatId: string, o?: { quiet?: boolean }) =>
        void changes.push({ chatId, ...(o?.quiet ? { quiet: true } : {}) }),
    });
    const scheduler = mkScheduler(deps);
    try {
      const rec = scheduler.start({
        chatId: 'c-pr',
        command: 'echo one; sleep 0.3; echo two',
        description: 'progress',
        timeoutSec: 60,
        cwd: deps.home,
      });
      expect(scheduler.progressOf(rec)).toEqual({});
      await flushUntil(
        () => changes.some((c) => c.quiet) && scheduler.progressOf(rec).lastLine !== undefined,
      );
      expect(scheduler.progressOf(rec).lastLine).toMatch(/^(one|two)$/);
      writeFileSync(rec.outputFile, 'changed behind the cache\n');
      expect(scheduler.progressOf(rec).lastLine).not.toBe('changed behind the cache');
      await flushUntil(() => scheduler.list('c-pr')[0]!.status !== 'running');
      expect(scheduler.progressOf(scheduler.list('c-pr')[0]!).lastLine).toBeDefined();
    } finally {
      scheduler.dispose();
    }
  });

  it('names the chats with a running watch without scanning them again', async () => {
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      scheduler.start({
        chatId: 'c-live',
        command: 'sleep 5',
        description: 'live',
        timeoutSec: 60,
        cwd: deps.home,
      });
      expect(scheduler.activeChatIds()).toEqual(['c-live']);
      scheduler.stop('c-live', scheduler.list('c-live')[0]!.taskId);
    } finally {
      scheduler.dispose();
    }
  });

  it('checks in with the agent every interval while running, filling the prompt template', async () => {
    let t = 1_000_000;
    editPrompts({
      'agent.watch-check-in': '"{description}" up {running}, last: {lastOutput} ({taskId})',
    });
    const deps = makeDeps({
      now: () => t,
      checkIn: () => ({ intervalMs: 3_600_000 }),
    });
    const scheduler = mkScheduler(deps);
    try {
      const rec = scheduler.start({
        chatId: 'c-ci',
        command: 'echo step 4; sleep 30',
        description: 'deploy',
        timeoutSec: 86_400,
        cwd: deps.home,
      });
      await flushUntil(() => readProgress(rec.outputFile).lastLine === 'step 4');
      t += 3_599_000;
      await new Promise((r) => setTimeout(r, 100));
      expect(deps.delivered).toHaveLength(0);
      t += 2_000;
      await flushUntil(() => deps.delivered.length === 1);
      expect(deps.delivered[0]!.message).toBe(
        `[watch] "deploy" up 1h00m, last: step 4 (${rec.taskId})`,
      );
      t += 3_600_000;
      await flushUntil(() => deps.delivered.length === 2);
      scheduler.stop('c-ci', rec.taskId);
    } finally {
      resetPrompts();
      scheduler.dispose();
    }
  });

  it('honours a per-watch check-in interval and restarts the clock when it is changed', async () => {
    let t = 1_000_000;
    const deps = makeDeps({ now: () => t });
    const scheduler = mkScheduler(deps);
    try {
      const rec = scheduler.start({
        chatId: 'c-pw',
        command: 'sleep 30',
        description: 'long wait',
        timeoutSec: 86_400,
        checkInSec: 5 * 3600,
        cwd: deps.home,
      });
      expect(scheduler.nextCheckInAt(rec)).toBe(t + 5 * 3600 * 1000);
      t += 3_700_000; // past the 1h default, well before 5h
      await new Promise((r) => setTimeout(r, 100));
      expect(deps.delivered).toHaveLength(0);
      expect(scheduler.setCheckIn('c-pw', rec.taskId, 600)).toBe(true);
      expect(scheduler.nextCheckInAt(scheduler.list('c-pw')[0]!)).toBe(t + 600_000);
      t += 601_000;
      await flushUntil(() => deps.delivered.length === 1);
      scheduler.stop('c-pw', rec.taskId);
      expect(scheduler.setCheckIn('c-pw', rec.taskId, 600)).toBe(false);
    } finally {
      scheduler.dispose();
    }
  });

  it('leaves a watch stopped during a slow delivery stopped, and never reports it killed', async () => {
    let t = 1_000_000;
    let stopper: (() => void) | undefined;
    const deps = makeDeps({ now: () => t });
    const base = deps.deliver;
    deps.deliver = async (chatId: string, message: string) => {
      base(chatId, message);
      await new Promise((r) => setTimeout(r, 50));
      stopper?.();
      if (stopper) await new Promise((r) => setTimeout(r, 100)); // let the killed process disappear
    };
    const scheduler = mkScheduler(deps);
    try {
      const a = scheduler.start({
        chatId: 'c-st',
        command: 'sleep 30',
        description: 'a',
        timeoutSec: 86_400,
        checkInSec: 60,
        cwd: deps.home,
      });
      const b = scheduler.start({
        chatId: 'c-st',
        command: 'sleep 30',
        description: 'b',
        timeoutSec: 86_400,
        checkInSec: 60,
        cwd: deps.home,
      });
      stopper = () => {
        scheduler.stop('c-st', a.taskId);
        scheduler.stop('c-st', b.taskId);
      };
      t += 120_000; // both check-ins due; delivering the first stops both mid-tick
      await flushUntil(() => deps.delivered.length >= 1);
      await new Promise((r) => setTimeout(r, 400));
      for (const r of scheduler.list('c-st')) {
        expect(r.status).toBe('stopped');
        expect(r.killed).toBeUndefined();
      }
      expect(deps.delivered.some((d) => /killed/.test(d.message))).toBe(false);
    } finally {
      scheduler.dispose();
    }
  });

  it('does not re-run a watch that finished while the host was down; reports its real exit code', async () => {
    const depsA = makeDeps();
    const schedulerA = mkScheduler(depsA);
    const rec = schedulerA.start({
      chatId: 'c-done',
      command: 'exit 3',
      description: 'finishes during downtime',
      timeoutSec: 600,
      cwd: depsA.home,
    });
    schedulerA.dispose();
    await flushUntil(() => existsSync(rec.exitFile!));
    const depsB = makeDeps({
      home: depsA.home,
      dirForChat: depsA.dirForChat,
      allChatIds: () => ['c-done'],
    });
    const schedulerB = mkScheduler(depsB);
    try {
      await flushUntil(() => depsB.delivered.length > 0);
      const after = schedulerB.list('c-done')[0];
      expect(after?.status).toBe('failed');
      expect(after?.exitCode).toBe(3);
      expect(after?.killed).toBeUndefined();
    } finally {
      schedulerB.dispose();
    }
  });

  it('names a reboot as the cause and includes the last output lines', async () => {
    const depsA = makeDeps();
    const schedulerA = mkScheduler(depsA);
    const rec = schedulerA.start({
      chatId: 'c-boot',
      command: 'echo hello-tail; sleep 30',
      description: 'killed by reboot',
      rerunOnReboot: false,
      timeoutSec: 600,
      cwd: depsA.home,
    });
    schedulerA.dispose();
    await flushUntil(() => readProgress(rec.outputFile).lastLine === 'hello-tail');
    process.kill(-rec.pid, 'SIGKILL');
    const depsB = makeDeps({
      home: depsA.home,
      dirForChat: depsA.dirForChat,
      allChatIds: () => ['c-boot'],
      bootTime: () => Date.now() + 1000,
    });
    const schedulerB = mkScheduler(depsB);
    try {
      await flushUntil(() => depsB.delivered.length > 0);
      const msg = depsB.delivered[0]!.message;
      expect(msg).toMatch(/rebooted/);
      expect(msg).toContain('hello-tail');
      expect(msg).toContain('echo hello-tail; sleep 30');
    } finally {
      schedulerB.dispose();
    }
  });

  it('re-runs a watch killed by a reboot, keeping its task id, and says so in one line', async () => {
    const depsA = makeDeps();
    const schedulerA = mkScheduler(depsA);
    const rec = schedulerA.start({
      chatId: 'c-rerun',
      command: 'echo run-marker; sleep 30',
      description: 'wait for pr',
      timeoutSec: 600,
      cwd: depsA.home,
    });
    schedulerA.dispose();
    await flushUntil(() => readProgress(rec.outputFile).lastLine === 'run-marker');
    process.kill(-rec.pid, 'SIGKILL');
    const depsB = makeDeps({
      home: depsA.home,
      dirForChat: depsA.dirForChat,
      allChatIds: () => ['c-rerun'],
      bootTime: () => Date.now() + 1000,
    });
    const schedulerB = mkScheduler(depsB);
    try {
      await flushUntil(() => depsB.delivered.length > 0);
      const after = schedulerB.list('c-rerun')[0]!;
      expect(after.taskId).toBe(rec.taskId);
      expect(after.status).toBe('running');
      expect(after.pid).not.toBe(rec.pid);
      expect(after.rerunCount).toBe(1);
      expect(after.killed).toBeUndefined();
      expect(depsB.delivered[0]!.message).toMatch(/restarted after a reboot/);
      expect(depsB.delivered[0]!.message).not.toMatch(/NOT been re-run/);
      schedulerB.stop('c-rerun', rec.taskId);
    } finally {
      schedulerB.dispose();
    }
  });

  it('tells of a restricted command for as long as it runs, across a restart of the host', async () => {
    const running = new Set<string>();
    const outsideWork = (cwd: string) => {
      running.add(cwd);
      return () => void running.delete(cwd);
    };
    const depsA = makeDeps({ outsideWork });
    const schedulerA = mkScheduler(depsA);
    const opts = { command: 'sleep 30', description: 'waits', timeoutSec: 600, cwd: depsA.home };
    schedulerA.stop('c-out', schedulerA.start({ ...opts, chatId: 'c-out' }).taskId);
    expect(running.size).toBe(0);
    const rec = schedulerA.start({ ...opts, chatId: 'c-out', restricted: true });
    expect(running.size).toBe(1);
    schedulerA.dispose();
    running.clear();
    const schedulerB = mkScheduler(
      makeDeps({
        home: depsA.home,
        dirForChat: depsA.dirForChat,
        allChatIds: () => ['c-out'],
        outsideWork,
      }),
    );
    try {
      await flushUntil(() => running.size === 1);
      schedulerB.stop('c-out', rec.taskId);
      expect(running.size).toBe(0);
    } finally {
      schedulerB.dispose();
    }
  });

  it.each([
    ['its chat’s', false, 'mac'],
    ['a restricted turn’s', true, 'restricted'],
  ])(
    "gives the command its chat's id and %s token, at the start and again at a re-run after a reboot",
    async (_whose, restricted, mac) => {
      const depsA = makeDeps();
      const schedulerA = mkScheduler(depsA);
      const rec = schedulerA.start({
        chatId: 'c-env',
        command: 'echo "$PATCH_CHAT_ID $PATCH_CHAT_BEARER"; sleep 30',
        description: 'calls patch',
        timeoutSec: 600,
        restricted,
        cwd: depsA.home,
      });
      schedulerA.dispose();
      await flushUntil(() => readProgress(rec.outputFile).lastLine === `c-env chat.c-env.${mac}`);
      process.kill(-rec.pid, 'SIGKILL');
      const depsB = makeDeps({
        home: depsA.home,
        dirForChat: depsA.dirForChat,
        chatEnv: (chatId: string, again: boolean) => ({
          PATCH_CHAT_ID: chatId,
          PATCH_CHAT_BEARER: `after-reboot-${again ? 'restricted' : 'mac'}`,
        }),
        allChatIds: () => ['c-env'],
        bootTime: () => Date.now() + 1000,
      });
      const schedulerB = mkScheduler(depsB);
      try {
        await flushUntil(
          () => readProgress(rec.outputFile).lastLine === `c-env after-reboot-${mac}`,
        );
        schedulerB.stop('c-env', rec.taskId);
      } finally {
        schedulerB.dispose();
      }
    },
  );

  it('a watch re-run after a reboot that later dies on a plain restart is not taken for another reboot', async () => {
    // `startedAt` stays put across a re-run, so the boot before the re-run
    // still looked newer than it: every later death was re-run again.
    const depsA = makeDeps();
    const schedulerA = mkScheduler(depsA);
    const rec = schedulerA.start({
      chatId: 'c-rerun-once',
      command: 'echo run-marker; sleep 30',
      description: 'wait for pr',
      timeoutSec: 600,
      cwd: depsA.home,
    });
    schedulerA.dispose();
    await flushUntil(() => readProgress(rec.outputFile).lastLine === 'run-marker');
    process.kill(-rec.pid, 'SIGKILL');
    await new Promise((r) => setTimeout(r, 5));
    const bootTime = () => rec.startedAt + 2;
    const shared = {
      home: depsA.home,
      dirForChat: depsA.dirForChat,
      allChatIds: () => ['c-rerun-once'],
      bootTime,
    };
    const depsB = makeDeps(shared);
    const schedulerB = mkScheduler(depsB);
    await flushUntil(() => depsB.delivered.length > 0);
    const rerun = schedulerB.list('c-rerun-once')[0]!;
    expect(rerun.rerunCount).toBe(1);
    schedulerB.dispose();
    process.kill(-rerun.pid, 'SIGKILL');
    const depsC = makeDeps(shared);
    const schedulerC = mkScheduler(depsC);
    try {
      await flushUntil(() => depsC.delivered.length > 0);
      expect(depsC.delivered[0]!.message).toMatch(/host restarted.*NOT been re-run/s);
      expect(schedulerC.list('c-rerun-once')[0]!.rerunCount).toBe(1);
    } finally {
      schedulerC.dispose();
    }
  });

  it('does not re-run a reboot-killed watch after a plain host restart', async () => {
    const depsA = makeDeps();
    const schedulerA = mkScheduler(depsA);
    const rec = schedulerA.start({
      chatId: 'c-norerun',
      command: 'sleep 30',
      description: 'host restart only',
      timeoutSec: 600,
      cwd: depsA.home,
    });
    schedulerA.dispose();
    process.kill(-rec.pid, 'SIGKILL');
    const depsB = makeDeps({
      home: depsA.home,
      dirForChat: depsA.dirForChat,
      allChatIds: () => ['c-norerun'],
      bootTime: () => 0,
    });
    const schedulerB = mkScheduler(depsB);
    try {
      await flushUntil(() => depsB.delivered.length > 0);
      expect(schedulerB.list('c-norerun')[0]?.killed).toBe(true);
      expect(depsB.delivered[0]!.message).toMatch(/NOT been re-run/);
    } finally {
      schedulerB.dispose();
    }
  });

  it('does not wait forever on an unrelated process that inherited the saved pid', async () => {
    const depsA = makeDeps();
    const schedulerA = mkScheduler(depsA);
    const rec = schedulerA.start({
      chatId: 'c-reuse',
      command: 'sleep 30',
      description: 'pid reused',
      timeoutSec: 600,
      cwd: depsA.home,
    });
    schedulerA.dispose();
    // The pid is still alive, but its start time is not the one recorded.
    const depsB = makeDeps({
      home: depsA.home,
      dirForChat: depsA.dirForChat,
      allChatIds: () => ['c-reuse'],
      processStart: () => 'Thu Jan  1 00:00:00 1970',
    });
    const schedulerB = mkScheduler(depsB);
    try {
      await flushUntil(() => depsB.delivered.length > 0);
      expect(schedulerB.list('c-reuse')[0]?.killed).toBe(true);
    } finally {
      schedulerB.dispose();
      process.kill(-rec.pid, 'SIGKILL');
    }
  });
});

describe('readProgress tail read', () => {
  it('returns the last line of a large output without needing the whole file', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'patch-progress-')));
    const f = join(dir, 'out.log');
    writeFileSync(f, `${'x'.repeat(200_000)}\nfirst\nlast line\n\n`);
    expect(readProgress(f).lastLine).toBe('last line');
    expect(readProgress(join(dir, 'missing.log'))).toEqual({});
  });
});

describe('WatchScheduler wakeOnMatch', () => {
  it('wakes the chat on matching lines while the command keeps running', async () => {
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      const rec = scheduler.start({
        chatId: 'c-match',
        command: 'echo noise; echo GUARD: spend high; sleep 5',
        description: 'guard',
        timeoutSec: 600,
        cwd: deps.home,
        wakeOnMatch: '^GUARD:',
      });
      await flushUntil(() => deps.delivered.length > 0);
      const msg = deps.delivered[0]!.message;
      expect(msg).toMatch(/^\[watch\].*matching \/\^GUARD:\/ and is still running/);
      expect(msg).toContain('GUARD: spend high');
      expect(msg).not.toContain('noise');
      expect(scheduler.list('c-match')[0]?.status).toBe('running');
      // Already-scanned lines are not delivered again.
      await new Promise((r) => setTimeout(r, 150));
      expect(deps.delivered).toHaveLength(1);
      scheduler.stop('c-match', rec.taskId);
    } finally {
      scheduler.dispose();
    }
  });

  it('never matches a half-written line, and delivers it once complete', async () => {
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      const rec = scheduler.start({
        chatId: 'c-partial',
        command: 'printf "GUARD: par"; sleep 0.3; printf "tial\\n"; sleep 5',
        description: 'partial',
        timeoutSec: 600,
        cwd: deps.home,
        wakeOnMatch: '^GUARD:',
      });
      await new Promise((r) => setTimeout(r, 150));
      expect(deps.delivered).toHaveLength(0);
      await flushUntil(() => deps.delivered.length > 0);
      expect(deps.delivered[0]!.message).toContain('GUARD: partial');
      scheduler.stop('c-partial', rec.taskId);
    } finally {
      scheduler.dispose();
    }
  });

  it('rejects an invalid regular expression at start', () => {
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      expect(() =>
        scheduler.start({
          chatId: 'c-bad',
          command: 'true',
          description: 'd',
          timeoutSec: 60,
          cwd: deps.home,
          wakeOnMatch: '(',
        }),
      ).toThrow(/valid regular expression/);
      expect(scheduler.list('c-bad')).toEqual([]);
    } finally {
      scheduler.dispose();
    }
  });
});

describe('WatchScheduler poll — one failing watch', () => {
  it('is logged and does not stop the others or escape the poll', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (r: unknown): void => {
      unhandled.push(r);
    };
    process.on('unhandledRejection', onUnhandled);
    const deps = makeDeps();
    const scheduler = mkScheduler(deps);
    try {
      // The first watch's output cannot be read (EISDIR stands in for EACCES).
      const bad = scheduler.start({
        chatId: 'bad',
        command: 'sleep 5',
        description: 'd',
        timeoutSec: 600,
        cwd: deps.home,
        wakeOnMatch: 'x',
      });
      rmSync(bad.outputFile);
      mkdirSync(bad.outputFile);
      scheduler.start({
        chatId: 'good',
        command: 'true',
        description: 'd',
        timeoutSec: 600,
        cwd: deps.home,
      });
      await flushUntil(() => deps.delivered.some((d) => d.chatId === 'good'));
      expect(unhandled).toEqual([]);
      scheduler.stop('bad', bad.taskId);
    } finally {
      scheduler.dispose();
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
