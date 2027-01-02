import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureClient, outbox, submitChange, usePresenceStore } from '../src/index.js';
import { changeFrames } from '../src/changes/frames.js';
import { networkChanged } from '../src/stores/presenceStore.js';
import { platformBase, wire } from './memory.js';

const link = (s: 'connected' | 'reconnecting'): void =>
  usePresenceStore.getState().setConnection(s);
const pin = { chatId: 'a', pinned: true };

let fetchMock: ReturnType<typeof vi.fn>;

/** A request on the first connection is never answered; one on the next is, at once. */
beforeEach(() => {
  configureClient(platformBase);
  wire.reset();
  fetchMock = vi.fn((_url: string, init: RequestInit) =>
    fetchMock.mock.calls.length > 1
      ? Promise.resolve(new Response('{}'))
      : new Promise((_resolve, reject) =>
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason)),
        ),
  );
  vi.stubGlobal('fetch', fetchMock);
  usePresenceStore.setState({ everConnected: true });
  link('connected');
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const e of outbox.list()) if (e.kind === 'change') outbox.discard(e.lane, e.localId);
});

const sent = (n: number): Promise<void> =>
  vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(n));
const done = (): Promise<void> => vi.waitFor(() => expect(outbox.inLane('a')).toEqual([]));

it('a change on a connection that died goes again in its place when the link is back', async () => {
  await submitChange('chat.pin', pin);
  await sent(1);
  link('reconnecting');
  link('connected');
  await done();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect((fetchMock.mock.calls[0]![1] as RequestInit).signal!.aborted).toBe(true);
});

it('a change made while the link was down does too', async () => {
  link('reconnecting');
  await submitChange('chat.pin', pin);
  await sent(1);
  link('connected');
  await done();
});

it('a change goes again when the route changes under it', async () => {
  await submitChange('chat.pin', pin);
  await sent(1);
  networkChanged.emit();
  await done();
});

it('a change discarded while it waits is not sent again', async () => {
  const id = await submitChange('chat.pin', pin);
  await sent(1);
  outbox.discard('a', id);
  link('reconnecting');
  link('connected');
  await new Promise((r) => setTimeout(r, 10));
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('a change that is a frame, made while the link was down, leaves once', async () => {
  changeFrames.takesChanges(true);
  link('reconnecting');
  await submitChange('chat.stop', { chatId: 'a' });
  link('connected');
  await vi.waitFor(() => expect(wire.sent).toHaveLength(1));
  const { id } = wire.sent[0] as { id: string };
  changeFrames.result({ type: 'change.result', id, outcome: 'done' });
  await vi.waitFor(() => expect(outbox.inLane('a/stop')).toEqual([]));
  expect(wire.sent).toHaveLength(1);
});
