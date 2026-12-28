// What a recording that could not be read says and does: "not now" waits for its host and carries on when that host
// returns; a refusal is a plain sentence kept with Retry and Discard; neither holds up another recording.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  hostReturned,
  keepUnread,
  readFailure,
  useChatStore,
  useUnreadReads,
  dropUnread,
} from '../../src/index.js';

afterEach(() => {
  for (const id of Object.keys(useUnreadReads.getState().reads)) dropUnread(id);
  useChatStore.setState({ chats: {} });
});

const offline = new ApiError(503, 'host_offline: The host is offline', { error: 'host_offline' });
const refused = new ApiError(400, 'bad_audio: could not decode', {
  error: 'bad_audio',
  message: 'could not decode',
});

describe('readFailure', () => {
  it('a host that is away is "not now"', () => {
    expect(readFailure(offline)).toEqual({ kind: 'waiting' });
  });

  it('a refusal is a plain sentence, never the raw code', () => {
    const f = readFailure(refused);
    expect(f.kind).toBe('refused');
    if (f.kind === 'refused') {
      expect(f.sentence).not.toContain('bad_audio');
      expect(f.sentence.length).toBeGreaterThan(0);
    }
  });

  it("an error that is not the server's is a refusal in its own words", () => {
    const f = readFailure(new Error('disk gone'));
    expect(f.kind).toBe('refused');
  });
});

describe('keepUnread', () => {
  const read = (id: string, hostId: string | null, retry = vi.fn()) => {
    keepUnread({ id, label: id, hostId, state: { kind: 'waiting' }, retry, discard: vi.fn() });
    return retry;
  };

  it('a read waiting for a host carries on when that host returns, and not before', () => {
    const retry = read('a', 'h1');
    hostReturned.emit('h2');
    expect(retry).not.toHaveBeenCalled();
    hostReturned.emit('h1');
    expect(retry).toHaveBeenCalledTimes(1);
    expect(useUnreadReads.getState().reads['a']).toBeUndefined();
  });

  it('two reads waiting for different hosts do not wake each other', () => {
    const a = read('a', 'h1');
    const b = read('b', 'h2');
    hostReturned.emit('h2');
    expect(b).toHaveBeenCalledTimes(1);
    expect(a).not.toHaveBeenCalled();
    expect(useUnreadReads.getState().reads['a']).toBeDefined();
    hostReturned.emit('h1');
    expect(a).toHaveBeenCalledTimes(1);
  });

  it('a read with no known host carries on when any host returns', () => {
    const retry = read('a', null);
    hostReturned.emit('h9');
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('a refusal stays, with Retry and Discard, whatever hosts do', () => {
    const retry = vi.fn();
    keepUnread({
      id: 'r',
      label: 'r',
      hostId: 'h1',
      state: { kind: 'refused', sentence: 'The recording could not be read' },
      retry,
      discard: vi.fn(),
    });
    hostReturned.emit('h1');
    expect(retry).not.toHaveBeenCalled();
    expect(useUnreadReads.getState().reads['r']?.state.kind).toBe('refused');
  });
});

describe('hostOf', () => {
  it('names the host of a chat', async () => {
    const { hostOfChat } = await import('../../src/index.js');
    useChatStore.setState({ chats: { c1: { hostId: 'h1' } } } as never);
    expect(hostOfChat('c1')).toBe('h1');
    expect(hostOfChat('nope')).toBeNull();
  });
});
