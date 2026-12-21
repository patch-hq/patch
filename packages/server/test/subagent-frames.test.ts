import { describe, expect, it, vi } from 'vitest';
import type { ChatSummary, WireEvent } from '@patch/wire';
import { aboutSubagent, ordinaryChats } from '../src/subagent-frames.js';

const rows: Record<string, Partial<ChatSummary>> = {
  kid: { subagentOf: 'parent' },
  parent: {},
};
const chatState = { held: (id: string) => rows[id] as ChatSummary | undefined };
const frame = (chatId: string, extra: object = {}) =>
  ({ type: 'chat.state', chatId, lastUpdated: 1, ...extra }) as WireEvent;

describe('aboutSubagent', () => {
  it('knows a subagent by the frame that names its parent', () => {
    expect(aboutSubagent(chatState, frame('new', { subagentOf: 'parent' }))).toBe(true);
  });

  it('knows a subagent by its row for every other frame', () => {
    expect(
      aboutSubagent(chatState, { type: 'chat.stopped', chatId: 'kid', reason: '' } as WireEvent),
    ).toBe(true);
  });

  it('says no for an ordinary chat, an unknown chat and a frame with no chat', () => {
    expect(aboutSubagent(chatState, frame('parent'))).toBe(false);
    expect(aboutSubagent(chatState, frame('nobody'))).toBe(false);
    expect(aboutSubagent(chatState, { type: 'folders.list' } as WireEvent)).toBe(false);
  });
});

describe('ordinaryChats', () => {
  it('passes on the frames of ordinary chats and holds back a subagent’s', () => {
    const seen = vi.fn();
    const handler = ordinaryChats(chatState, seen);
    handler(frame('kid'));
    handler(frame('parent'));
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledWith(frame('parent'));
  });
});
