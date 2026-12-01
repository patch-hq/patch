// What the display page's Chats list and call captions are built from (spec/16 § Screens).

import { describe, it, expect } from 'vitest';
import {
  activeCount,
  ago,
  callTurns,
  groupForScreen,
  stateLabel,
  stateOf,
  threadItems,
  IDLE_LIMIT,
} from '../screen/chats.js';
import type { ChatEventEntry } from '../stores/chatStore.js';
import type { ChatRow } from '../stores/types.js';

function row(chatId: string, over: Partial<ChatRow> & { state?: string } = {}): ChatRow {
  const { state, ...rest } = over;
  return {
    chatId,
    name: chatId,
    hostId: 'h',
    folder: '/f',
    permissionMode: 'default',
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 1000,
    lastUserActivity: 1000,
    awaitingPermission: false,
    lastReadSeq: 5,
    lastSeq: 5,
    jobId: null,
    snoozedUntil: null,
    ...(state ? { chatStatus: { state, since: 1 } } : { chatStatus: { state: 'idle', since: 1 } }),
    ...rest,
  } as unknown as ChatRow;
}

describe('groupForScreen', () => {
  it('puts chats waiting on the user first, then working, then idle', () => {
    const g = groupForScreen([
      row('a', { state: 'idle' }),
      row('b', { state: 'running' }),
      row('c', { state: 'waiting_for_user' }),
      row('d', { state: 'failed' }),
    ]);
    expect(g.waiting.map((r) => r.chatId).sort()).toEqual(['c', 'd']);
    expect(g.working.map((r) => r.chatId)).toEqual(['b']);
    expect(g.idle.map((r) => r.chatId)).toEqual(['a']);
    expect(activeCount(g)).toBe(3);
  });
  it('orders each group by latest activity and keeps the idle list short', () => {
    const many = Array.from({ length: IDLE_LIMIT + 4 }, (_, i) =>
      row(`i${i}`, { state: 'idle', lastUpdated: i }),
    );
    const g = groupForScreen(many);
    expect(g.idle).toHaveLength(IDLE_LIMIT);
    expect(g.idle[0]!.chatId).toBe(`i${IDLE_LIMIT + 3}`);
  });
  it('leaves archived chats out', () => {
    const g = groupForScreen([row('x', { status: 'archived' })]);
    expect(g.idle).toEqual([]);
  });
  it('labels each state', () => {
    expect(stateOf(row('w', { state: 'waiting_for_user' }))).toBe('waiting');
    expect(stateLabel(row('w', { state: 'waiting_for_user' }))).toBe('Waiting on you');
    expect(stateLabel(row('f', { state: 'failed' }))).toBe('Failed');
    expect(stateLabel(row('r', { state: 'running' }))).toBe('Working');
    expect(stateLabel(row('i'))).toBe('Idle');
  });
});

describe('ago', () => {
  it('is the compact age', () => {
    expect(ago(0, 30_000)).toBe('just now');
    expect(ago(0, 6 * 60_000)).toBe('6m');
    expect(ago(0, 3 * 86_400_000)).toBe('3d');
  });
});

const msg = (
  seq: number,
  role: 'user' | 'assistant',
  content: string,
  streaming = false,
): ChatEventEntry =>
  ({ seq, kind: 'message', role, content, ...(streaming ? { streaming } : {}) }) as ChatEventEntry;
const tool = (seq: number): ChatEventEntry =>
  ({ seq, kind: 'tool_call', tool: 'Bash' }) as ChatEventEntry;

describe('threadItems', () => {
  it('shows the messages, folding each run of tool calls into one line', () => {
    const items = threadItems([
      msg(1, 'user', 'hi'),
      tool(2),
      tool(3),
      msg(4, 'assistant', '**done**'),
    ]);
    expect(items).toEqual([
      { kind: 'me', text: 'hi' },
      { kind: 'tool', text: 'Used 2 tools' },
      { kind: 'agent', text: 'done' },
    ]);
  });
  it('keeps only the latest few', () => {
    const entries = Array.from({ length: 20 }, (_, i) => msg(i, 'user', `m${i}`));
    expect(threadItems(entries)).toHaveLength(6);
    expect(threadItems(entries).at(-1)!.text).toBe('m19');
  });
});

describe('callTurns', () => {
  it('captions the latest turns, the reply still streaming, and the words being heard', () => {
    const t = callTurns(
      [
        msg(1, 'assistant', 'Morning.'),
        msg(2, 'user', 'Hold the merge.'),
        msg(3, 'assistant', 'Understood', true),
      ],
      '',
      '',
      'MANAGER',
    );
    expect(t.map((x) => [x.who, x.now])).toEqual([
      ['Patch', false],
      ['You', false],
      ['Patch', true],
    ]);
    const heard = callTurns([msg(1, 'assistant', 'Hello')], 'ok so', '', 'YOU');
    expect(heard.at(-1)).toMatchObject({ who: 'You', text: 'ok so', now: true });
  });
  it('falls back to the call line only when the chat has said nothing', () => {
    expect(callTurns([], '', 'Hello there', 'MANAGER')).toEqual([
      { who: 'Patch', text: 'Hello there', you: false, now: true },
    ]);
  });
});
