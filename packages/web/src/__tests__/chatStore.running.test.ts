import { describe, it, expect, beforeEach } from 'vitest';
import { useChatStore } from '../stores/chatStore.js';

const agent = (id: string): never =>
  ({ kind: 'agent', id, label: id, status: 'running', startedAt: 1, canStop: true }) as never;

function publish(chatId: string, items: never[], problems?: never[]): void {
  useChatStore.getState().applyEvent({
    type: 'chat.running',
    chatId,
    items,
    ...(problems ? { problems } : {}),
  } as never);
}

describe('chat.running', () => {
  beforeEach(() => useChatStore.getState()._reset());

  it('replaces a chat’s list whole and leaves other chats alone', () => {
    publish('c1', [agent('a'), agent('b')]);
    publish('c2', [agent('z')]);
    publish('c1', [agent('b')]);
    const { running } = useChatStore.getState();
    expect(running['c1']!.items.map((i) => i.id)).toEqual(['b']);
    expect(running['c2']!.items.map((i) => i.id)).toEqual(['z']);
  });

  it('drops problems the next list no longer carries', () => {
    publish('c1', [], [{ kind: 'process', message: 'x' } as never]);
    expect(useChatStore.getState().running['c1']!.problems).toHaveLength(1);
    publish('c1', []);
    expect(useChatStore.getState().running['c1']!.problems).toBeUndefined();
  });
});
