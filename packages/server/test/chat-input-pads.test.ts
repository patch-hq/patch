import { describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { chatFrames, type ChatFrameDeps } from '../src/ws/surface-frames/chat.js';

type Input = Extract<WireEvent, { type: 'chat.input' }>;

function frame(enqueued: boolean) {
  const send = vi.fn();
  const onUserInput = vi.fn(async () => {});
  const deps = {
    hostLink: { send, hostId: () => 'h1' },
    onUserInput,
    serverQueue: { enqueue: () => enqueued },
  } as unknown as ChatFrameDeps;
  const handler = chatFrames(deps)['chat.input'] as (e: Input, c: unknown, l: unknown) => void;
  const conn = { surfaceId: 's1', watchedChats: new Set<string>() };
  const event = { type: 'chat.input', chatId: 'c1', message: 'hi', localId: 'l1' } as Input;
  handler(event, conn, { error: vi.fn() });
  return { send, onUserInput };
}

describe('a user message sends the pending Pad changes of its chat', () => {
  it('when the message goes straight to the host', () => {
    const { send, onUserInput } = frame(false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(onUserInput).toHaveBeenCalledWith('c1');
  });

  it('when the server queue holds the message', () => {
    const { send, onUserInput } = frame(true);
    expect(send).not.toHaveBeenCalled();
    expect(onUserInput).toHaveBeenCalledWith('c1');
  });
});
