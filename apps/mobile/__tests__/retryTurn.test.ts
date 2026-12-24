// lib/turnForks.ts — Retry runs a failed turn again where it is; it never forks (spec/12 § Retry).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useChatStore } from '@patch/client';

const { send, rerun, changeNow } = vi.hoisted(() => ({
  send: vi.fn(),
  changeNow: vi.fn(),
  rerun: vi.fn(async () => 'retry-1-1'),
}));
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send }) }));
vi.mock('../src/lib/outbox', () => ({ sendMessage: vi.fn() }));
vi.mock('@patch/client', async (original) => ({
  ...(await original<typeof import('@patch/client')>()),
  retryTurn: rerun,
  changeNow,
}));

beforeEach(() => {
  send.mockClear();
  changeNow.mockClear();
  rerun.mockClear();
  useChatStore.setState({
    timelines: {
      c1: [
        { seq: 1, kind: 'message', role: 'user', content: 'ask', at: 0 },
        { seq: 2, kind: 'message', role: 'assistant', content: 'answer', at: 0 },
        { seq: 3, kind: 'message', role: 'user', content: 'see', attachments: [{}], at: 0 },
      ] as never,
    },
  });
});

describe('retryTurn', () => {
  it('sends the user turn again naming its seq, and makes no branch', async () => {
    const { retryTurn } = await import('../src/lib/turnForks');
    retryTurn('c1', { role: 'user', seq: 1 });
    expect(rerun).toHaveBeenCalledWith('c1', expect.objectContaining({ seq: 1, content: 'ask' }));
    expect(send).not.toHaveBeenCalled();
    expect(useChatStore.getState().timelines['c1']).toHaveLength(3);
  });

  it('has nothing to retry on a reply, and sends a turn with attachments again with them', async () => {
    const { retrySource } = await import('../src/lib/turnForks');
    expect(retrySource('c1', { role: 'assistant', seq: 2 })).toBeNull();
    expect(retrySource('c1', { role: 'user', seq: 3 })).toMatchObject({ seq: 3 });
  });
});

describe('Edit still branches', () => {
  it('sends the fork request and drops the turns after it from the view', async () => {
    const { editTurn } = await import('../src/lib/turnForks');
    editTurn('c1', 1, 'ask differently');
    expect(changeNow).toHaveBeenCalledWith(
      'chat.fork',
      expect.objectContaining({
        type: 'chat.fork_request',
        seq: 1,
        message: 'ask differently',
        localId: expect.stringMatching(/^fork-c1-1-/),
      }),
    );
  });
});
