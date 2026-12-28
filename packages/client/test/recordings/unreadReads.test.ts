// What a recording that could not be read says and does: "not now" waits for a host (any host: a clip has no home)
// and carries on when one is back or the device is back on the link; a refusal is a plain sentence kept with Retry
// and Discard; neither holds up another recording.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  dropUnread,
  keepUnread,
  readFailure,
  usePresenceStore,
  useUnreadReads,
  type UnreadRead,
} from '../../src/index.js';
import { hostBack, watchHostReturns } from '../../src/files/hostAway.js';

const offline = new ApiError(503, 'host_offline: The host is offline', { error: 'host_offline' });
const refused = new ApiError(400, 'bad_audio: could not decode', {
  error: 'bad_audio',
  message: 'could not decode',
});

const presence = () => usePresenceStore.getState();
const hostsUp = (...up: boolean[]) =>
  presence().setHosts(
    up.map((online, i) => ({ hostId: `h${i + 1}`, online, accounts: [] }) as never),
  );

beforeEach(() => {
  watchHostReturns();
  presence().setConnection('connected');
  hostsUp();
});

afterEach(() => {
  for (const id of Object.keys(useUnreadReads.getState().reads)) dropUnread(id);
});

describe('readFailure', () => {
  it('a host that is away is "not now", and the only thing that waits', () => {
    expect(readFailure(offline)).toEqual({ kind: 'waiting' });
    expect(readFailure(new ApiError(504, 'timed out', { error: 'daemon_timeout' }))).toEqual({
      kind: 'waiting',
    });
    expect(readFailure(new Error('the host is offline')).kind).toBe('refused');
  });

  it("a refusal keeps the server's reason beside errorCopy's plain title, never as the title", () => {
    const f = readFailure(refused);
    expect(f).toEqual({
      kind: 'refused',
      sentence: 'Recording not read',
      detail: 'bad_audio: could not decode',
    });
  });

  it('a plain error says why in its own words under the same title', () => {
    expect(readFailure(new Error('the transcriber is not answering'))).toEqual({
      kind: 'refused',
      sentence: 'Recording not read',
      detail: 'the transcriber is not answering',
    });
  });

  it('a failure that said nothing is the title alone, and is never called a host refusing', () => {
    expect(readFailure(new Error(''))).toEqual({
      kind: 'refused',
      sentence: 'Recording not read',
      detail: '',
    });
    const none = readFailure(new ApiError(500, '', {}));
    expect(none.kind).toBe('refused');
    if (none.kind === 'refused') expect(none.sentence).toBe('Recording not read');
  });
});

describe('keepUnread', () => {
  const waiting = (id: string, retry = vi.fn()): UnreadRead => ({
    id,
    label: id,
    target: id,
    state: { kind: 'waiting' },
    retry,
    discard: vi.fn(),
  });

  it('a read waiting for a host carries on when any host returns', () => {
    hostsUp(false);
    const retry = vi.fn();
    keepUnread(waiting('a', retry));
    expect(retry).not.toHaveBeenCalled();
    presence().setHostOnline('h1', true);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(useUnreadReads.getState().reads['a']).toBeUndefined();
  });

  it('two reads waiting both go when a host returns, and neither held up the other', () => {
    hostsUp(false, false);
    const a = vi.fn();
    const b = vi.fn();
    keepUnread(waiting('a', a));
    keepUnread(waiting('b', b));
    presence().setHostOnline('h2', true);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('the device link is down while a host returns: it carries on when the device is back', () => {
    hostsUp(false);
    const retry = vi.fn();
    keepUnread(waiting('a', retry));
    presence().setConnection('reconnecting');
    // The return is not seen live: the greeting that follows the reconnect is how the device learns of it.
    hostsUp(true);
    expect(retry).toHaveBeenCalledTimes(1);
    presence().setConnection('connected');
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('a device that reconnects while a host is online carries on, even when no return was seen', () => {
    hostsUp(true);
    presence().setConnection('reconnecting');
    const retry = vi.fn();
    keepUnread(waiting('a', retry));
    // The server said no host, and the device is still not sure; the link coming back is the cue.
    retry.mockClear();
    presence().setConnection('connected');
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('does not carry on for a reconnect while every host is still away', () => {
    hostsUp(false);
    presence().setConnection('reconnecting');
    const retry = vi.fn();
    keepUnread(waiting('a', retry));
    presence().setConnection('connected');
    expect(retry).not.toHaveBeenCalled();
  });

  it('a host that returned between the failure and the keeping is not missed, and the server saying offline again does not loop', async () => {
    hostsUp(true);
    const entry = waiting('a');
    // Each attempt fails the same way and is kept again, as a read does.
    entry.retry = vi.fn(() => keepUnread(entry));
    keepUnread(entry);
    await Promise.resolve();
    await Promise.resolve();
    expect(entry.retry).toHaveBeenCalledTimes(1);
    expect(useUnreadReads.getState().reads['a']).toBeDefined();
    // Waiting now for something real to happen.
    hostBack.emit('h1');
    expect(entry.retry).toHaveBeenCalledTimes(2);
  });

  it('a refusal stays, with Retry and Discard, whatever hosts do', () => {
    hostsUp(false);
    const retry = vi.fn();
    keepUnread({
      id: 'r',
      label: 'r',
      target: 'r',
      state: { kind: 'refused', sentence: 'Recording not read', detail: 'why' },
      retry,
      discard: vi.fn(),
    });
    presence().setHostOnline('h1', true);
    presence().setConnection('reconnecting');
    presence().setConnection('connected');
    expect(retry).not.toHaveBeenCalled();
    expect(useUnreadReads.getState().reads['r']?.state.kind).toBe('refused');
  });
});
