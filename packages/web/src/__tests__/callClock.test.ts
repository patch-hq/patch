// lib/callClock.ts — the call's clock on web and desktop keeps its timers in a
// dedicated worker, so they fire with the tab in the background (spec/07 § A
// call keeps going in the background). jsdom has no Worker; this drives the
// real module and the real worker file against a stand-in Worker.
//
// The server's CSP (`script-src 'self'`, no worker-src) refuses blob: and data:
// workers. On the desktop shell that made `new Worker` throw inside the call
// line's dial, so a call's bar stayed on "Connecting…" for the whole call. The
// worker must be created from a script URL on the app's own origin.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/** Runs callClockWorker.ts on this thread's timers, behind the worker's own globals. */
class FileWorker {
  static last: FileWorker | null = null;
  static urls: string[] = [];
  static inner: { onmessage: ((e: { data: unknown }) => void) | null } = { onmessage: null };
  static post: (data: number) => void = () => undefined;
  onmessage: ((e: MessageEvent<number>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  readonly posted: unknown[] = [];
  constructor(url: URL | string) {
    FileWorker.urls.push(String(url));
    FileWorker.post = (data) => this.onmessage?.({ data } as MessageEvent<number>);
    FileWorker.last = this;
  }
  postMessage(data: unknown): void {
    this.posted.push(data);
    FileWorker.inner.onmessage?.({ data });
  }
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.doUnmock('../lib/callClock.js');
  FileWorker.urls = [];
  FileWorker.inner = { onmessage: null };
  vi.stubGlobal('Worker', FileWorker);
  // Vitest turns the worker URL into a bare path; resolve it on the app's origin.
  const RealURL = URL;
  vi.stubGlobal(
    'URL',
    class extends RealURL {
      constructor(u: string | URL, base?: string | URL) {
        super(u, String(u).startsWith('/') ? 'http://app.test' : base);
      }
    },
  );
  // The worker file's globals.
  vi.stubGlobal('self', FileWorker.inner);
  vi.stubGlobal('postMessage', (d: number) => FileWorker.post(d));
  await import('../lib/callClockWorker.js');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('callClock', () => {
  it('fires a timer from the worker, once', async () => {
    const { callClock } = await import('../lib/callClock.js');
    const fn = vi.fn();
    callClock.setTimeout(fn, 3000);
    expect(FileWorker.last!.posted).toEqual([{ op: 'set', id: 1, ms: 3000 }]);
    vi.advanceTimersByTime(2999);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('a cleared timer is cleared in the worker and never fires', async () => {
    const { callClock } = await import('../lib/callClock.js');
    const fn = vi.fn();
    const h = callClock.setTimeout(fn, 1000);
    callClock.clearTimeout(h);
    expect(FileWorker.last!.posted.at(-1)).toEqual({ op: 'clear', id: h });
    vi.advanceTimersByTime(5000);
    expect(fn).not.toHaveBeenCalled();
  });

  it('the worker is a script on the app origin, never a blob: or data: URL (CSP)', async () => {
    const { callClock } = await import('../lib/callClock.js');
    callClock.setTimeout(() => undefined, 1);
    expect(FileWorker.urls).toHaveLength(1);
    expect(FileWorker.urls[0]).toMatch(/callClockWorker/);
    expect(FileWorker.urls[0]).not.toMatch(/^(blob|data):/);
  });

  it('there is no call clock without a Worker (NO FALLBACK)', async () => {
    vi.stubGlobal('Worker', undefined);
    const { callClock } = await import('../lib/callClock.js');
    expect(() => callClock.setTimeout(() => undefined, 1)).toThrow(/no Worker/);
  });
});
