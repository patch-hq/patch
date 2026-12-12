// A failure the host writes into the transcript as a system message must land
// as an error card, not as a plain paragraph that reads as the model talking.
import { describe, it, expect } from 'vitest';
import { useChatStore } from '../src/stores/chatStore';

describe('chat.message with error: true', () => {
  it('becomes one error entry, once, however often it is replayed', () => {
    const s = useChatStore.getState();
    s.applyEvent({ type: 'chat.spawned', hostId: 'd1', chatId: 'ce', folder: '~/p' });
    const ev = {
      type: 'chat.message' as const,
      chatId: 'ce',
      role: 'system' as const,
      content: 'This turn failed: Codex process exited (0)',
      error: true as const,
      seq: 7,
    };
    s.applyEvent(ev);
    s.applyEvent(ev);
    const list = useChatStore.getState().timelines['ce'] ?? [];
    const errs = list.filter((e) => e.seq === 7);
    expect(errs).toHaveLength(1);
    expect(errs[0]!.kind).toBe('error');
    expect(errs[0]!.content).toBe('This turn failed: Codex process exited (0)');
  });

  it('leaves an ordinary system message alone', () => {
    const s = useChatStore.getState();
    s.applyEvent({ type: 'chat.spawned', hostId: 'd1', chatId: 'cf', folder: '~/p' });
    s.applyEvent({ type: 'chat.message', chatId: 'cf', role: 'system', content: 'note', seq: 3 });
    expect(useChatStore.getState().timelines['cf']?.[0]?.line).toEqual({
      type: 'notice',
      text: 'note',
    });
  });

  it('is not what anyone said, so it leaves the chat preview alone', () => {
    const s = useChatStore.getState();
    s.applyEvent({ type: 'chat.spawned', hostId: 'd1', chatId: 'cp', folder: '~/p' });
    s.applyEvent({
      type: 'chat.message',
      chatId: 'cp',
      role: 'assistant',
      content: 'hello',
      seq: 1,
    });
    s.applyEvent({
      type: 'chat.message',
      chatId: 'cp',
      role: 'system',
      content: 'This turn failed',
      error: true,
      seq: 2,
    });
    expect(useChatStore.getState().chats['cp']?.preview).toBe('hello');
  });
});
