// Names what the host was doing while its event loop was stuck.
//
// The loop-lag sampler only measures: it says the loop stopped for 40 s and cannot say why, because
// whatever stopped the loop also stopped the code that would look. A worker thread is not stopped. It
// watches a pulse the main thread writes on every sampler tick; when the pulse is a second old it
// attaches to the main thread's own V8 inspector (`Session.connectToMainThread`: no port, no debugger
// client) and takes a CPU profile until the main thread is back, or a few seconds have passed. What
// is reported is function names, file names and line numbers, and the share of the time each took.
// A thread inside one native call that never returns to JavaScript cannot be profiled: the report
// says `blocked` and names nothing.
// No argument, variable or string value is ever read: a CPU profile does not contain them.
//
// It costs one idle worker thread whose timer wakes four times a second to read a number, plus one
// store of a number per sampler tick on the main thread. The profiler runs only during a stall.

import { Worker } from 'node:worker_threads';

/** The pulse is this old before the main thread counts as stuck. */
const STUCK_MS = 1000;
/** A profile is cut here if the main thread is still stuck; the next one starts when it recovers. */
const MAX_CAPTURE_MS = 5000;

export interface StallFrame {
  /** `function file:line`, where the function starts; the file is a base name, never a full path. */
  at: string;
  /** The line inside it that most samples were on: for a call already running when the profile began, the call to what runs. */
  hotLine?: number;
  /** Share of the captured time, in percent, spent in the function itself. */
  selfPct: number;
  /** Share of the captured time with the function anywhere on the stack. */
  totalPct: number;
}

export interface StallReport {
  /** How long the pulse had been missing when the capture began. */
  stuckMs: number;
  /** How long the capture ran, from the moment the stall was noticed. */
  capturedMs: number;
  /**
   * The main thread could not answer the profiler until the stall was nearly over: it was inside one
   * native call that does not return to JavaScript (a synchronous wait on a child process, a disk, a
   * pipe or a lock). The profiler's start is handled by the main thread, so nothing of the stall was
   * sampled, on any system; what a profile would then show ran after the stall and is left out.
   */
  blocked: boolean;
  /** How long the main thread took to answer the profiler's first request. Seconds here mean it was not running JavaScript. */
  unresponsiveMs: number;
  /** Profile samples taken; few means the thread was not running JS at all. */
  samples: number;
  /** Share of the samples with no JS running (blocked in native code, or waiting). */
  nativePct: number;
  /** Share of the samples in garbage collection. */
  gcPct: number;
  /** The functions with the most time on the stack, largest first. Many small calls show here as their caller. */
  busiest: StallFrame[];
  /** The functions with the most time of their own, largest first. */
  hottest: StallFrame[];
}

export interface StallWatch {
  /** The main thread is turning: call from the loop-lag sampler's every tick. */
  beat(): void;
  stop(): void;
}

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const inspector = require('node:inspector');
const { pulse, stuckMs, maxCaptureMs } = workerData;
const beat = new BigInt64Array(pulse);
const lastBeat = () => Number(Atomics.load(beat, 0));
let capturing = false;
let handled = false;
let lastTick = Date.now();

function frameName(node) {
  const f = node.callFrame;
  const file = String(f.url || '').split('/').pop() || '';
  const fn = f.functionName || '(anonymous)';
  return file ? fn + ' ' + file + ':' + (f.lineNumber + 1) : fn;
}

function summarise(profile, stuck, capturedMs, unresponsiveMs, blocked) {
  if (blocked) {
    return { stuckMs: stuck, capturedMs, blocked: true, unresponsiveMs, samples: profile.samples.length, nativePct: 100, gcPct: 0, busiest: [], hottest: [] };
  }
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
  const self = new Map();
  const total = new Map();
  const lines = new Map();
  for (const n of profile.nodes) {
    for (const t of n.positionTicks || []) {
      const k = frameName(n);
      const per = lines.get(k) || new Map();
      per.set(t.line, (per.get(t.line) || 0) + t.ticks);
      lines.set(k, per);
    }
  }
  const hotLine = (k) => {
    const per = lines.get(k);
    if (!per) return undefined;
    return [...per.entries()].sort((a, b) => b[1] - a[1])[0][0];
  };
  let all = 0, native = 0, gc = 0;
  profile.samples.forEach((id, i) => {
    const w = profile.timeDeltas[i] || 0;
    const node = byId.get(id);
    if (!node) return;
    all += w;
    const name = node.callFrame.functionName;
    if (name === '(idle)') return;
    if (name === '(program)') native += w;
    if (name === '(garbage collector)') gc += w;
    const own = frameName(node);
    self.set(own, (self.get(own) || 0) + w);
    const seen = new Set();
    for (let cur = id; cur !== undefined; cur = parent.get(cur)) {
      const n = byId.get(cur);
      if (!n || n.callFrame.functionName === '(root)') continue;
      const k = frameName(n);
      if (seen.has(k)) continue;
      seen.add(k);
      total.set(k, (total.get(k) || 0) + w);
    }
  });
  const pct = (v) => (all > 0 ? Math.round((v / all) * 1000) / 10 : 0);
  const rank = (m, by) => [...m.entries()]
    .filter(([k]) => !k.startsWith('(program)') && !k.startsWith('(idle)') && !k.startsWith('(garbage'))
    .sort((a, b) => b[1] - a[1]).slice(0, 8)
    .map(([k]) => ({ at: k, hotLine: hotLine(k), selfPct: pct(self.get(k) || 0), totalPct: pct(total.get(k) || 0) }));
  return {
    stuckMs: stuck, capturedMs, blocked: false, unresponsiveMs, samples: profile.samples.length,
    // No sample at all: the thread never ran JavaScript while profiled (blocked in the kernel), which is all native.
    nativePct: all > 0 ? pct(native) : 100, gcPct: pct(gc),
    busiest: rank(total), hottest: rank(self).sort((a, b) => b.selfPct - a.selfPct),
  };
}

function post(session, method, params) {
  return new Promise((resolve, reject) =>
    session.post(method, params, (err, result) => (err ? reject(err) : resolve(result))));
}

async function capture() {
  capturing = true;
  const began = Date.now();
  const stuck = began - lastBeat();
  const session = new inspector.Session();
  try {
    session.connectToMainThread();
    await post(session, 'Profiler.enable');
    const unresponsiveMs = Date.now() - began;
    await post(session, 'Profiler.setSamplingInterval', { interval: 1000 });
    await post(session, 'Profiler.start');
    const startedAt = Date.now();
    while (Date.now() - lastBeat() >= stuckMs && Date.now() - began < maxCaptureMs) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const recovered = Date.now() - lastBeat() < stuckMs;
    const { profile } = await post(session, 'Profiler.stop');
    // The profile began when the main thread got back to JavaScript; if it was back to turning within a
    // moment of that, the stall itself was never profiled.
    const blocked =
      recovered && Date.now() - startedAt < 400 && (unresponsiveMs >= 250 || profile.samples.length < 20);
    parentPort.postMessage({ report: summarise(profile, stuck, Date.now() - began, unresponsiveMs, blocked) });
  } catch (err) {
    parentPort.postMessage({ failed: String(err && err.message || err) });
  } finally {
    try { session.disconnect(); } catch {}
    // Not again until the main thread has been seen turning.
    while (Date.now() - lastBeat() >= stuckMs) await new Promise((r) => setTimeout(r, 100));
    capturing = false;
  }
}

setInterval(() => {
  const now = Date.now();
  // This thread was itself not running (the machine slept): nothing is known about the main thread.
  const lateSelf = now - lastTick - 250;
  lastTick = now;
  if (capturing || lateSelf > 500) return;
  if (now - lastBeat() >= stuckMs) void capture();
}, 250);
parentPort.postMessage({ ready: true });
`;

export function startStallWatch(opts: {
  onReport: (report: StallReport) => void;
  onFailure: (message: string) => void;
  stuckMs?: number;
  maxCaptureMs?: number;
}): StallWatch {
  const pulse = new SharedArrayBuffer(8);
  const cell = new BigInt64Array(pulse);
  const beat = (): void => void Atomics.store(cell, 0, BigInt(Date.now()));
  beat();
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: {
      pulse,
      stuckMs: opts.stuckMs ?? STUCK_MS,
      maxCaptureMs: opts.maxCaptureMs ?? MAX_CAPTURE_MS,
    },
  });
  worker.unref();
  worker.on('message', (m: { report?: StallReport; failed?: string }) => {
    if (m.report) opts.onReport(m.report);
    else if (m.failed !== undefined) opts.onFailure(m.failed);
  });
  worker.on('error', (err) => opts.onFailure(`the stall watcher stopped: ${err.message}`));
  return { beat, stop: () => void worker.terminate() };
}

/** The watcher as the host runs it: every report goes to the log, a failure of the watcher loudly. */
export function logStalls(
  logger: { error: (fields: object, message: string) => void },
  opts: { stuckMs?: number; maxCaptureMs?: number } = {},
): StallWatch {
  return startStallWatch({
    ...opts,
    onReport: (stall) =>
      logger.error({ stall }, 'host event loop stall: what the main thread was doing'),
    onFailure: (err) =>
      logger.error({ err }, 'host event loop stall: the watcher could not profile the main thread'),
  });
}
