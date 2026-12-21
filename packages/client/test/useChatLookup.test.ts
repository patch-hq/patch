import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, useChatLookup, useChatStore, type ChatLookup } from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (chatId: string): never =>
  ({
    chatId,
    folder: '/p',
    name: chatId,
    hostId: 'h',
    permissionMode: 'auto',
    status: 'archived',
  }) as never;

let lookup: ChatLookup;
const roots: ReturnType<typeof create>[] = [];
const mount = async (chatId: string | null): Promise<void> => {
  const Probe = (): null => {
    lookup = useChatLookup(chatId);
    return null;
  };
  await act(async () => void roots.push(create(createElement(Probe))));
};

beforeEach(() => {
  useChatStore.getState()._reset();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  vi.restoreAllMocks();
});

describe('useChatLookup', () => {
  it('looks nothing up for no chat', async () => {
    const get = vi.spyOn(api, 'getChat');
    await mount(null);
    expect(lookup.phase).toBe('looking');
    expect(get).not.toHaveBeenCalled();
  });

  it('merges the chat it finds, so it opens as itself', async () => {
    vi.spyOn(api, 'getChat').mockResolvedValue(row('c1'));
    await mount('c1');
    expect(lookup.phase).toBe('found');
    expect(useChatStore.getState().chats['c1']).toBeDefined();
  });

  it('is found at once for a chat the roster holds', async () => {
    useChatStore.getState().mergeChats([{ chatId: 'c1', folder: '/p' } as never]);
    const get = vi.spyOn(api, 'getChat');
    await mount('c1');
    expect(lookup.phase).toBe('found');
    expect(get).not.toHaveBeenCalled();
  });

  it('says absent only for a 404', async () => {
    vi.spyOn(api, 'getChat').mockRejectedValue(new ApiError(404, 'gone', null));
    await mount('c1');
    expect(lookup.phase).toBe('absent');
  });

  it('reports any other failure with its message, and Retry looks again', async () => {
    const get = vi.spyOn(api, 'getChat').mockRejectedValueOnce(new Error('HTTP 500'));
    await mount('c1');
    expect(lookup).toMatchObject({ phase: 'failed', message: 'HTTP 500' });
    get.mockResolvedValueOnce(row('c1'));
    await act(async () => (lookup as { retry(): void }).retry());
    expect(lookup.phase).toBe('found');
  });

  it('reports a reply that is not a chat row rather than merging it', async () => {
    vi.spyOn(api, 'getChat').mockResolvedValue({ chatId: 'c1' } as never);
    await mount('c1');
    expect(lookup).toMatchObject({ phase: 'failed' });
    expect(useChatStore.getState().chats['c1']).toBeUndefined();
  });

  it('ignores an answer, or a failure, that arrives after the lookup was abandoned', async () => {
    let settle!: { ok(r: never): void; fail(e: Error): void };
    const get = vi
      .spyOn(api, 'getChat')
      .mockImplementation(() => new Promise((ok, fail) => (settle = { ok, fail })));
    await mount('c1');
    await act(async () => roots.splice(0).forEach((r) => r.unmount()));
    await act(async () => settle.ok(row('c1')));
    expect(useChatStore.getState().chats['c1']).toBeUndefined();
    await mount('c2');
    await act(async () => roots.splice(0).forEach((r) => r.unmount()));
    await act(async () => settle.fail(new Error('late')));
    expect(get).toHaveBeenCalledTimes(2);
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining('could not look up'));
  });
});
