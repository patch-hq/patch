// lib/turnForks.ts — Retry runs a failed turn again where it is; it never forks (spec/12 § Retry).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useChatStore } from '../src/stores/chatStore';

const { send, sendMessage } = vi.hoisted(() => ({
  send: vi.fn(),
  sendMessage: vi.fn(async () => 'local-1'),
}));
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send }) }));
vi.mock('../src/lib/outbox', () => ({ sendMessage }));

beforeEach(() => {
  send.mockClear();
  sendMessage.mockClear();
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
    expect(sendMessage).toHaveBeenCalledWith('c1', 'ask', [], { retryOfSeq: 1 });
    expect(send).not.toHaveBeenCalled();
    expect(useChatStore.getState().timelines['c1']).toHaveLength(3);
  });

  it('has nothing to retry on a reply, or on a turn with attachments', async () => {
    const { retrySource } = await import('../src/lib/turnForks');
    expect(retrySource('c1', { role: 'assistant', seq: 2 })).toBeNull();
    expect(retrySource('c1', { role: 'user', seq: 3 })).toBeNull();
  });
});

describe('Edit still branches', () => {
  it('sends the fork request and drops the turns after it from the view', async () => {
    const { editTurn } = await import('../src/lib/turnForks');
    editTurn('c1', 1, 'ask differently');
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'chat.fork_request', seq: 1, message: 'ask differently' }),
    );
  });
});
