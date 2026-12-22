// A record write still in flight when the server stops fails because of the stop, not because of a fault.
// An error line is filed as a bug (#2554), so that failure must be a warning; a failure on a live link stays one.

import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import type WebSocket from 'ws';
import { EPOCH, memoryIngest } from './host-link-fixture.js';
import { InboundHostLink } from '../src/host-link.js';
import { HostInbox } from '../src/host-inbox.js';

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  send(): void {}
  close(): void {
    this.emit('close', 1011, Buffer.from(''));
  }
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));

function run(closeFirst: boolean): { warn: string[]; error: string[] } {
  const warn: string[] = [];
  const error: string[] = [];
  const logger = {
    warn: (o: unknown, m?: string) => void warn.push(m ?? JSON.stringify(o)),
    error: (o: unknown, m?: string) => void error.push(m ?? JSON.stringify(o)),
    info: () => undefined,
    debug: () => undefined,
    child: () => logger,
  } as never;
  const link = new InboundHostLink({
    logger,
    inbox: new HostInbox({ logger }),
    ingest: memoryIngest({ logger }),
  });
  const fs = new FakeSocket();
  link.attach(fs as unknown as WebSocket, 'd1', EPOCH);
  let release: (() => void) | undefined;
  link.onEvent(
    () =>
      new Promise<void>((_, reject) => {
        release = () => reject(new Error('database is closed'));
      }) as never,
  );
  fs.emit(
    'message',
    Buffer.from(
      JSON.stringify({
        type: 'host.outbox',
        position: 1,
        event: { type: 'chat.message', chatId: 'c1', role: 'assistant', content: 'hi', seq: 1 },
      }),
    ),
  );
  void (async () => {
    await flush();
    if (closeFirst) await link.close();
    release?.();
  })();
  return { warn, error };
}

describe('a record write that fails', () => {
  it('as the server stops is a warning, not an error', async () => {
    const logs = run(true);
    await flush();
    await flush();
    expect(logs.error.filter((m) => m.includes('the record could not take it'))).toEqual([]);
    expect(logs.warn.some((m) => m.includes('the record could not take it'))).toBe(true);
  });

  it('on a live link is still an error', async () => {
    const logs = run(false);
    await flush();
    await flush();
    expect(logs.error.some((m) => m.includes('the record could not take it'))).toBe(true);
  });
});
