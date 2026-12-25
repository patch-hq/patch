// A stall names itself: a worker thread profiles the main thread while it is stuck (src/stallWatch.ts).

import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { logStalls, type StallWatch } from '../src/stallWatch.js';

const {
  outerFunctionThatCallsTheLongLoop,
  blockOnASynchronousChild,
  hashItSynchronously,
  blockOnAnAtomicsWait,
  blockOnASynchronousRead,
  chainedWorkThatNeverYields,
} = createRequire(import.meta.url)(
  './fixtures/stall-work.cjs',
) as typeof import('./fixtures/stall-work.cjs');

const lines: string[] = [];
const logger = pino({ level: 'info' }, { write: (chunk: string) => void lines.push(chunk) });
let watch: StallWatch | undefined;
let pulse: ReturnType<typeof setInterval> | undefined;

/** What the host's sampler does: a pulse on every tick. */
function start(opts: { stuckMs?: number; maxCaptureMs?: number } = {}) {
  lines.length = 0;
  watch = logStalls(logger, { stuckMs: 200, ...opts });
  pulse = setInterval(() => watch!.beat(), 50);
}
function expectBlocked(
  stall: {
    blocked: boolean;
    unresponsiveMs: number;
    samples: number;
    busiest: unknown[];
    hottest: unknown[];
  },
  atLeastMs: number,
) {
  expect(stall.blocked).toBe(true);
  expect(stall.unresponsiveMs).toBeGreaterThanOrEqual(atLeastMs);
  expect(stall.busiest).toEqual([]);
  expect(stall.hottest).toEqual([]);
}

afterEach((ctx) => {
  show(ctx.task.name);
  clearInterval(pulse);
  watch?.stop();
});

const logged = () => lines.join('');
/** The whole report, printed so a failure on another system can be read from the log. */
const show = (label: string) =>
  console.log(
    `STALL-REPORT ${process.platform} ${label} ${lines.find((l) => l.includes('what the main thread was doing')) ?? 'none'}`,
  );
const reported = () =>
  vi_waitFor(() => expect(logged()).toContain('what the main thread was doing'));
async function vi_waitFor(check: () => void) {
  const { vi } = await import('vitest');
  await vi.waitFor(check, { timeout: 15_000, interval: 100 });
}

describe('a stalled main thread names what it was doing', () => {
  it('names the function running one long native computation', async () => {
    start();
    await new Promise((r) => setTimeout(r, 150));
    hashItSynchronously(1500);
    await reported();
    const report = JSON.parse(lines.find((l) => l.includes('what the main thread was doing'))!);
    expect(logged()).toContain('hashItSynchronously');
    expect(logged()).toContain('pbkdf2Sync');
    expect(report.stall.stuckMs).toBeGreaterThanOrEqual(200);
  });

  it('says a thread blocked in the kernel could not be profiled, and names nothing', async () => {
    // The profiler is started by the main thread, which is inside one native call: it answers only when the call
    // returns, so nothing of the stall is sampled (Linux and macOS alike; what a profile would then show ran
    // after the stall, in unrelated code, and must not be reported as the cause).
    start();
    await new Promise((r) => setTimeout(r, 150));
    blockOnASynchronousChild(1.8);
    await reported();
    const report = JSON.parse(lines.find((l) => l.includes('what the main thread was doing'))!);
    expectBlocked(report.stall, 1000);
  });

  it('names the function waiting in Atomics.wait, which the profiler can interrupt', async () => {
    start();
    await new Promise((r) => setTimeout(r, 150));
    blockOnAnAtomicsWait(1800);
    await reported();
    expect(logged()).toContain('blockOnAnAtomicsWait');
    expect(JSON.parse(lines[0]!).stall.blocked).toBe(false);
  });

  it('says a read blocked on a named pipe could not be profiled', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stall-fifo-'));
    const fifo = join(dir, 'pipe');
    execFileSync('mkfifo', [fifo]);
    // The writer opens the pipe after 1.8 s; the read waits in the kernel until then.
    const writer = spawn('sh', ['-c', `sleep 1.8; echo hello > '${fifo}'`]);
    start();
    await new Promise((r) => setTimeout(r, 150));
    blockOnASynchronousRead(fifo);
    await reported();
    const report = JSON.parse(lines.find((l) => l.includes('what the main thread was doing'))!);
    expectBlocked(report.stall, 1000);
    writer.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  it('names the function holding the loop in one long JavaScript call, by itself or by its caller', async () => {
    start();
    await new Promise((r) => setTimeout(r, 150));
    outerFunctionThatCallsTheLongLoop(1800, 'x');
    await reported();
    // A call already running when the profile begins is credited to the function that made it.
    expect(logged()).toMatch(/outerFunctionThatCallsTheLongLoop|holdTheLoopInANamedFunction/);
  });

  it('logs names, files and numbers, never an argument', async () => {
    start();
    await new Promise((r) => setTimeout(r, 150));
    outerFunctionThatCallsTheLongLoop(1200, 'a-secret-argument-value');
    await reported();
    expect(logged()).not.toContain('a-secret-argument-value');
    // A file is a base name, not a path on this machine.
    expect(logged()).not.toContain(process.cwd());
  });

  it('finds chained work that saturates the loop although no single call is long', async () => {
    start();
    await new Promise((r) => setTimeout(r, 150));
    await chainedWorkThatNeverYields(1800);
    await reported();
    const report = JSON.parse(lines.find((l) => l.includes('what the main thread was doing'))!);
    const busiest = report.stall.busiest.map((f: { at: string }) => f.at).join('\n');
    // The caller of the many small steps is what is on the stack the whole time; the steps are what is hot.
    expect(busiest).toContain('chainedWorkThatNeverYields');
    expect(report.stall.hottest.map((f: { at: string }) => f.at).join('\n')).toContain(
      'oneSmallStepOfChainedWork',
    );
  });

  it('says nothing while the loop is turning', async () => {
    start();
    await new Promise((r) => setTimeout(r, 1500));
    expect(logged()).toBe('');
  });
});
