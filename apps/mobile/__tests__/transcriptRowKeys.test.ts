// A row's key is what the list remounts on. It comes from facts that do not move, so loading an
// older page or committing a send redraws nothing that is already on screen.

import { describe, it, expect, beforeEach } from 'vitest';
import { rowsFromTimeline } from '@patch/wire/rows';
import { useChatStore, type ChatEventEntry } from '../src/stores/chatStore';

const ctx = { handoffs: {}, turnEnds: [] };
const message = (seq: number): ChatEventEntry => ({
  seq,
  kind: 'message',
  role: 'assistant',
  content: `m${seq}`,
  at: seq,
});
const call = (seq: number): ChatEventEntry => ({
  seq,
  kind: 'tool_call',
  tool: 'Read',
  callId: `c${seq}`,
  at: seq,
});

beforeEach(() => {
  useChatStore.setState({ timelines: {} });
});

describe('transcript row keys', () => {
  it('stay put when an older page is loaded above them', () => {
    const newer = [message(10), call(11), call(12), message(13)];
    const shown = rowsFromTimeline(newer, [], ctx);
    const older = [message(1), call(2), call(3), call(4), message(5)];
    const after = rowsFromTimeline([...older, ...newer], shown, ctx);
    for (const row of shown) expect(after).toContain(row);
  });

  it('are kept by a send when the host commits it', () => {
    const store = useChatStore.getState();
    store.appendLocalUserMessage('c1', 'hello', 'L1', undefined, undefined);
    const [sending] = rowsFromTimeline(useChatStore.getState().timelines['c1']!, [], ctx);
    store.applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 4,
      role: 'user',
      content: 'hello',
      localId: 'L1',
    });
    const [sent] = rowsFromTimeline(useChatStore.getState().timelines['c1']!, [], ctx);
    expect(sent?.key).toBe(sending?.key);
  });
});
