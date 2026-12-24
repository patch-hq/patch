// What the display page's Chats list and call captions are built from (spec/16 § Screens).

import { describe, it, expect } from 'vitest';
import {
  activeCount,
  callTurns,
  chatArtifacts,
  groupForScreen,
  inOrderOf,
  stateLabel,
  stateOf,
  threadItems,
} from '../screen/chats.js';
import { type ChatEventEntry, type ChatRow } from '@patch/client';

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
    readSeq: 5,
    lastSeq: 5,
    jobId: null,
    snoozedUntil: null,
    ...(state ? { chatStatus: { state, since: 1 } } : { chatStatus: { state: 'idle', since: 1 } }),
    ...rest,
  } as unknown as ChatRow;
}

describe('inOrderOf', () => {
  it('keeps the order shown; only a chat that changes group moves, to the end of the new one', () => {
    const at = (id: string, lastUpdated: number, state = 'idle') => row(id, { lastUpdated, state });
    const was = groupForScreen([at('a', 3), at('b', 2), at('c', 1), at('w', 1, 'running')]);
    const now = groupForScreen([
      at('a', 3),
      at('b', 9, 'running'),
      at('c', 8),
      at('w', 1, 'running'),
    ]);
    const g = inOrderOf(was, now);
    expect(g.idle.map((r) => r.chatId)).toEqual(['a', 'c']);
    expect(g.working.map((r) => r.chatId)).toEqual(['w', 'b']);
  });
});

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
  it('orders each group by latest activity and leaves no idle chat out', () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      row(`i${i}`, { state: 'idle', lastUpdated: i }),
    );
    const g = groupForScreen(many);
    expect(g.idle).toHaveLength(30);
    expect(g.idle[0]!.chatId).toBe('i29');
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
      { key: '1', kind: 'me', text: 'hi' },
      { key: 't2', kind: 'tool', text: 'Used 2 tools' },
      { key: '4', kind: 'agent', text: '**done**' },
    ]);
  });
  it('holds the whole thread, so it can be scrolled back', () => {
    const entries = Array.from({ length: 20 }, (_, i) => msg(i, 'user', `m${i}`));
    expect(threadItems(entries)).toHaveLength(20);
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

describe('artifacts in a thread', () => {
  const made = (id: string, seq: number, kind: string): ChatEventEntry =>
    ({
      key: `a${id}`,
      seq,
      kind: 'artifact',
      artifactId: id,
      artifactTitle: `Page ${id}`,
      artifactUrl: `/${id}`,
      artifactRef: { kind },
    }) as unknown as ChatEventEntry;
  const entries = [made('x', 9, 'artifact'), made('y', 4, 'artifact'), made('p', 10, 'pad')];

  it('are cards that open; a Pad, which needs the app, is not', () => {
    expect(threadItems(entries).map((i) => [i.kind, i.artifactId])).toEqual([
      ['artifact', 'x'],
      ['artifact', 'y'],
    ]);
  });
  it('are ordered by when each was last published', () => {
    expect(chatArtifacts(entries).map((a) => a.artifactId)).toEqual(['y', 'x']);
  });
});
