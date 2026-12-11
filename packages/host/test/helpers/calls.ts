import pino from 'pino';
import type { CallRecord } from '@patch/wire';
import { CallRegistry } from '../../src/calls/callRegistry.js';
import type { AudioServerHandle } from '../../src/audio/server.js';

/**
 * A call registry for a test's audio server: it keeps nothing on disk, and
 * `records` is every record it announced, in order. Give the handle to `attach`
 * once the server is up, so the registry can close and ask after its sessions.
 */
export function makeCalls(opts: { resumeWindowMs?: number; saved?: CallRecord[] } = {}) {
  const records: CallRecord[] = [];
  let server: Pick<AudioServerHandle, 'closeLine' | 'sessionById'> | undefined;
  const saved = { current: opts.saved ?? [] };
  const calls = new CallRegistry({
    store: { load: () => saved.current, save: (r) => void (saved.current = [...r]) },
    logger: pino({ level: 'silent' }),
    emit: (e) => {
      if (e.type === 'call.record') records.push(e.record);
    },
    lines: {
      close: (id, reason) => server?.closeLine(id, reason),
      has: (id) => server?.sessionById(id) !== undefined,
      unspoken: (id) => server?.sessionById(id)?.unspoken() ?? '',
    },
    ...(opts.resumeWindowMs !== undefined ? { resumeWindowMs: opts.resumeWindowMs } : {}),
  });
  return {
    calls,
    records,
    saved,
    attach: (s: Pick<AudioServerHandle, 'closeLine' | 'sessionById'>): void => void (server = s),
    /** The states one call went through. */
    states: (callId?: string): string[] =>
      records.filter((r) => callId === undefined || r.callId === callId).map((r) => r.state),
  };
}
