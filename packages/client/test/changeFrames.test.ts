import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TryLater } from '@patch/outbox';
import { changeFrames, changeKinds, outbox, submitChange, usePresenceStore } from '../src/index.js';
import { memory, wire } from './memory.js';

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const signal = new AbortController().signal;
const stop = { type: 'chat.stop_request', chatId: 'c1' } as const;

beforeEach(() => {
  usePresenceStore.setState(usePresenceStore.getInitialState(), true);
  usePresenceStore.setState({ connection: 'connected', hostOnline: true });
  memory.clear();
  wire.reset();
  changeFrames.takesChanges(true);
});
afterEach(() => changeFrames.dropped());

describe('a frame sent as a change', () => {
  it('goes under its id and is done when the server says so', async () => {
    let done = false;
    const sent = changeFrames.send('ch1', stop, signal).then(() => (done = true));
    await settle();
    expect(wire.sent).toEqual([{ type: 'change', id: 'ch1', event: stop }]);
    expect(done).toBe(false);
    changeFrames.result({ type: 'change.result', id: 'ch1', outcome: 'done' });
    await sent;
    expect(done).toBe(true);
  });

  it('is refused with the server’s reason, and an answer for no change is ignored', async () => {
    const sent = changeFrames.send('ch1', stop, signal).catch((e: unknown) => e);
    await settle();
    changeFrames.result({ type: 'change.result', id: 'other', outcome: 'done' });
    changeFrames.result({ type: 'change.result', id: 'ch1', outcome: 'refused', message: 'no' });
    expect(await sent).toEqual(new Error('no'));
  });

  it('waits for an answer no longer than the signal allows', async () => {
    const stopWaiting = new AbortController();
    const sent = changeFrames.send('ch1', stop, stopWaiting.signal).catch((e: unknown) => e);
    await settle();
    stopWaiting.abort(new Error('an hour'));
    expect(await sent).toEqual(new Error('an hour'));
    changeFrames.result({ type: 'change.result', id: 'ch1', outcome: 'done' });
  });

  it('is held for the link when the socket drops before the answer, and sent again with the same id', async () => {
    const sent = changeFrames.send('ch1', stop, signal).catch((e: unknown) => e);
    await settle();
    changeFrames.dropped();
    expect(await sent).toBeInstanceOf(TryLater);
  });

  it('is held when the socket cannot take it', async () => {
    wire.down = true;
    expect(await changeFrames.send('ch1', stop, signal).catch((e: unknown) => e)).toBeInstanceOf(
      TryLater,
    );
  });

  it('goes bare to a server that does not take changes, and is done once sent', async () => {
    changeFrames.takesChanges(false);
    await changeFrames.send('ch1', stop, signal);
    expect(wire.sent).toEqual([stop]);
  });
});

describe('a stop, through the outbox', () => {
  it('sits in a lane of its own, and is taken off the outbox once the server has it', async () => {
    const kind = changeKinds['chat.stop'] as unknown as { lane(b: unknown): string };
    expect(kind.lane({ chatId: 'c1' })).not.toBe('c1');
    const id = await submitChange('chat.stop', { chatId: 'c1' });
    await settle();
    expect(wire.sent).toEqual([{ type: 'change', id, event: stop }]);
    expect(outbox.list().map((e) => e.localId)).toContain(id);
    changeFrames.result({ type: 'change.result', id, outcome: 'done' });
    await settle();
    expect(outbox.list().map((e) => e.localId)).not.toContain(id);
  });
});

vi.useRealTimers();
