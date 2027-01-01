// What a chat is waiting on a person for (spec/04 § History): one rule, used by
// surfaces' history and by `patch_peek` / `patch_history`.

import { describe, it, expect } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { chatHistory, peekChat } from '../src/agent-reads.js';
import type { AppPost, ChatSummary, DecisionView } from '@patch/wire';
import { emptyFacts } from '../src/chat-status.js';
import { openRequestIds, pendingRequests } from '../src/pending-requests.js';
import { openStore } from './records/fixture.js';

const MAIN = 'c1-b0';

const ask = (requestId: string, tool: string, branchId = MAIN): WireEvent =>
  ({
    type: 'chat.permission_request',
    chatId: 'c1',
    requestId,
    seq: 0,
    request: { tool, args: {} },
    branchId,
  }) as WireEvent;

async function world(state: string) {
  const { store: records } = await openStore();
  await records.append([ask('q1', 'AskUserQuestion')]);
  records.noteRequest(ask('p1', 'Bash') as never);
  const row = {
    chatId: 'c1',
    hostId: 'host-b',
    folder: '/work/c1',
    activeBranchId: MAIN,
    branches: [],
    chatStatus: { state },
  } as unknown as ChatSummary;
  const posts: AppPost[] = [];
  return {
    records,
    row,
    posts,
    chatState: { open: async () => row },
    appItems: { waitingPosts: () => posts },
    subscriptions: { ofChat: () => [] },
  };
}

const ids = (events: WireEvent[]): string[] =>
  events.map((e) => (e as { requestId: string }).requestId);

describe('pendingRequests', () => {
  it('keeps a question open and an approval only while the chat waits on it', async () => {
    const idle = await world('idle');
    expect(ids(await pendingRequests(idle.records, 'c1', idle.row, MAIN))).toEqual(['q1']);
    const waiting = await world('waiting_for_user');
    expect(ids(await pendingRequests(waiting.records, 'c1', waiting.row, MAIN))).toEqual([
      'q1',
      'p1',
    ]);
  });

  it("lists a branch's questions by the branch they were asked on", async () => {
    const w = await world('idle');
    await w.records.append([{ ...ask('q2', 'AskUserQuestion', 'c1-b1'), seq: 1 } as WireEvent]);
    expect(ids(await pendingRequests(w.records, 'c1', w.row, MAIN))).toEqual(['q1']);
    expect(ids(await pendingRequests(w.records, 'c1', w.row, 'c1-b1'))).toEqual(['q2']);
  });

  it('answers once a request is resolved', async () => {
    const w = await world('waiting_for_user');
    await w.records.append([
      {
        type: 'chat.permission_response',
        chatId: 'c1',
        requestId: 'q1',
        approve: true,
      } as WireEvent,
    ]);
    expect(ids(await pendingRequests(w.records, 'c1', w.row, MAIN))).toEqual(['p1']);
  });

  it('is empty for a chat with nothing open', async () => {
    const { store } = await openStore();
    expect(await pendingRequests(store, 'nobody', undefined)).toEqual([]);
  });
});

describe('openRequestIds', () => {
  const facts = (over: object = {}) => ({ host: { ...emptyFacts().host, ...over } });
  const one = { requests: [{ id: 'p1', question: false }] };
  const at = (state: string, held = facts()) =>
    openRequestIds({ chatStatus: { state, since: 0 } } as unknown as ChatSummary, held);

  it('is what the host says it holds open', () => {
    expect(at('waiting_for_user', facts(one))).toEqual(['p1']);
    expect(at('idle')).toEqual([]);
    expect(at('waiting_for_user', facts({ declaredQuestion: true }))).toEqual([]);
  });

  it.each(['host_offline', 'host_restarting', 'queued_offline'])(
    'is not said while the host is away: %s',
    (state) => expect(at(state, facts(one))).toBeUndefined(),
  );

  it('is not said of a chat kept as waiting that its host has not reported since the server started', () =>
    expect(at('waiting_for_user')).toBeUndefined());
});

describe('what an agent reads of a chat that is waiting', () => {
  it('shows the open question in peek and in every history page', async () => {
    const w = await world('idle');
    const peek = await peekChat(w, 'c1');
    expect(peek.ok && ids(peek.result.pending as WireEvent[])).toEqual(['q1']);
    const history = await chatHistory(w, 'c1', 0, 1);
    expect(history.ok && ids(history.result.pending as WireEvent[])).toEqual(['q1']);
  });

  it('shows its open decision cards and waiting posts whole, until they are settled', async () => {
    const w = await world('waiting_for_user');
    const card: DecisionView = {
      id: 'd1',
      kind: 'choice',
      title: 'Which colour?',
      context: 'For the door.',
      options: ['Red', 'Blue'],
      createdAt: 1000,
    };
    const post: AppPost = {
      id: 'o1',
      at: 2000,
      about: 'Door',
      happened: 'Priced',
      needs: 'Buy it',
    };
    w.row.decisions = [card];
    w.posts.push(post);
    const shown = [
      { type: 'decision', ...card },
      { type: 'post', ...post },
    ];
    const read = async () => {
      const peek = await peekChat(w, 'c1');
      const history = await chatHistory(w, 'c1', 0, 1);
      if (!peek.ok || !history.ok) throw new Error('refused');
      expect(history.result.pending).toEqual(peek.result.pending);
      return peek.result.pending;
    };
    expect((await read()).slice(2)).toEqual(shown);
    // Surfaces get cards on the chat's row, so the requests they share stay requests only.
    expect(ids(await pendingRequests(w.records, 'c1', w.row, MAIN))).toEqual(['q1', 'p1']);
    w.row.decisions = [];
    w.posts.length = 0;
    expect(await read()).toHaveLength(2);
  });

  it('names no host in peek: the chat status says whether it is reachable', async () => {
    const out = await peekChat(await world('idle'), 'c1');
    expect(out.ok && 'hostId' in out.result.chat_state).toBe(false);
    expect(out.ok && 'hostOnline' in out.result.chat_state).toBe(false);
  });
});
