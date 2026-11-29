// The call clock's worker (see callClock.ts): holds the call's timers off the
// page's throttled main thread and posts each id back when it fires. A real
// bundled file, not a blob: the server's CSP only allows scripts from its own
// origin, and a blob worker is refused there.

type Op = { op: 'set'; id: number; ms: number } | { op: 'clear'; id: number };

const timers = new Map<number, ReturnType<typeof setTimeout>>();

self.onmessage = (e: MessageEvent<Op>): void => {
  const m = e.data;
  if (m.op === 'set') {
    timers.set(
      m.id,
      setTimeout(() => {
        timers.delete(m.id);
        postMessage(m.id);
      }, m.ms),
    );
  } else {
    clearTimeout(timers.get(m.id));
    timers.delete(m.id);
  }
};
export {};
