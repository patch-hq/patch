// A direct call runs on its device, so the host's log never sees what the line
// heard or dropped. This batches the call's trace lines (spec/07 § Direct calls)
// and posts them to the chat's host, where they are written under the call's id.

import type { DirectCallPost } from './direct-call-runtime.js';

const TRACE_FLUSH_MS = 5_000;
const MAX_LINES = 200;
const MAX_LINE_CHARS = 500;

export interface DirectCallTrace {
  /** Add a line to the call's trace; a trace for another call flushes the one before it. */
  record(chatId: string, callId: string, line: string): void;
  /** Post what is waiting now. */
  flush(): void;
}

export function createDirectCallTrace(
  post: () => DirectCallPost,
  now: () => number = Date.now,
): DirectCallTrace {
  let batch: { chatId: string; callId: string; lines: { at: number; line: string }[] } | null =
    null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function flush(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const sending = batch;
    if (sending === null || sending.lines.length === 0) return;
    batch = { ...sending, lines: [] };
    post()('/api/voice/direct/timing', sending).catch((e: Error) =>
      console.error('call trace:', e.message),
    );
  }

  return {
    record(chatId, callId, line) {
      if (batch === null || batch.callId !== callId) {
        flush();
        batch = { chatId, callId, lines: [] };
      }
      batch.lines.push({ at: now(), line: line.slice(0, MAX_LINE_CHARS) });
      if (batch.lines.length >= MAX_LINES) flush();
      else timer ??= setTimeout(flush, TRACE_FLUSH_MS);
    },
    flush,
  };
}
