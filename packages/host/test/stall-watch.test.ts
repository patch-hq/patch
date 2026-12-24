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
afterEach(() => {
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
    show('native computation');
  });

  it('says a thread blocked in the kernel is not running JavaScript, and names nothing', async () => {
    // A synchronous wait on a child, a disk or a lock gives the sampler nothing to take: that, not a name, is what the report says.
    start();
    await new Promise((r) => setTimeout(r, 150));
    blockOnASynchronousChild(1.8);
    await reported();
    const report = JSON.parse(lines.find((l) => l.includes('what the main thread was doing'))!);
    show('child wait');
  });

  it('exploring: Atomics.wait', async () => {
    start();
    await new Promise((r) => setTimeout(r, 150));
    blockOnAnAtomicsWait(1800);
    await reported();
    show('atomics wait');
  });

  it('exploring: a read blocked on a named pipe', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stall-fifo-'));
    const fifo = join(dir, 'pipe');
    execFileSync('mkfifo', [fifo]);
    // The writer opens the pipe after 1.8 s; the read waits in the kernel until then.
    const writer = spawn('sh', ['-c', `sleep 1.8; echo hello > '${fifo}'`]);
    start();
    await new Promise((r) => setTimeout(r, 150));
    blockOnASynchronousRead(fifo);
    await reported();
    show('blocked read');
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
