import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tailEvents, type TailSocket } from '../src/commands/logs.js';

function fakeSocket() {
  const handlers = new Map<string, (e: { type: string }) => void>();
  let stateCb: (s: string) => void = () => {};
  let closed = 0;
  const ws: TailSocket = {
    on: (t, cb) => handlers.set(t, cb),
    onState: (cb) => {
      stateCb = cb;
    },
    connect: async () => {
      stateCb('connecting');
      stateCb('connected');
    },
    close: async () => {
      closed++;
    },
  };
  return {
    ws,
    emit: (type: string) => handlers.get(type)?.({ type }),
    drop: () => stateCb('offline'),
    closed: () => closed,
  };
}

describe('logs tail', () => {
  it('fails when the connection drops, rather than ending as if all went well', async () => {
    // The wait never settled on a drop: the event loop drained and the command
    // exited 0 having said nothing.
    const s = fakeSocket();
    const done = tailEvents(s.ws, ['chat.message'], Number.POSITIVE_INFINITY, () => {});
    await Promise.resolve();
    s.emit('chat.message');
    s.drop();
    await assert.rejects(done, /lost the connection/);
  });

  it('ends cleanly after the asked-for number of events', async () => {
    const s = fakeSocket();
    const seen: string[] = [];
    const done = tailEvents(s.ws, ['chat.message'], 2, (e) => seen.push(e.type));
    await Promise.resolve();
    s.emit('chat.message');
    s.emit('chat.message');
    s.emit('chat.message');
    await done;
    s.drop();
    assert.deepEqual(seen, ['chat.message', 'chat.message']);
    assert.equal(s.closed(), 1);
  });
});
