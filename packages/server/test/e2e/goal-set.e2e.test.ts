// A goal set run end to end (spec/04 § Goals): REAL server + REAL host over the
// REAL link, set through the route a surface uses. Only the SDK is scripted, and a goal's judge
// chat with it. The judge runs once per stop, never on a timer: a not-complete verdict sends the
// agent back, a complete one starts the next goal, and a waiting one only records itself.

import { describe, it, expect, afterEach } from 'vitest';
import type { GoalSetInput, SystemLine, WireEvent } from '@patch/wire';
import { applyEvents, emptyRows, isQuietLine, lineOf, rowsOf } from '@patch/wire/rows';
import type { SdkBackend, SdkRunOptions } from '../../../host/src/sdkBackend.js';
import type { MockSdkBackend } from '../../../host/src/providers/claude/mock.js';
import { startHarness, record, until, type E2EHarness } from './harness.js';

let h: E2EHarness | undefined;
afterEach(async () => {
  if (h) await h.close();
  h = undefined;
});

const GOALS: GoalSetInput = {
  goals: [
    { id: 'g1', title: 'Write the report', instructions: '', items: [] },
    {
      id: 'g2',
      title: 'Ship it',
      instructions: '',
      items: [{ id: 'i1', text: 'Release approved' }],
    },
  ],
};

/** The goal judge scripted: each check reads the working chat, then calls `give_verdict` with the next of `verdicts`; the agent runs on the mock. */
function judgedBy(verdicts: unknown[], judged: SdkRunOptions[]) {
  return (mock: MockSdkBackend): Pick<SdkBackend, 'run'> => ({
    run: (o) => {
      if (!o.answerTool) return mock.run(o);
      judged.push(o);
      const verdict = verdicts[judged.length - 1];
      return (async function* () {
        if (verdict === undefined) throw new Error(`unexpected check ${judged.length}`);
        const { daemon } = h!;
        daemon.goals.reads.charge(o.chatId!, {}, daemon.delegates.parentOf(o.chatId!));
        o.answerTool!.reply!(verdict);
        yield { type: 'assistant' as const, content: 'judged', sessionId: `j${judged.length}` };
        yield { type: 'result' as const, sessionId: `j${judged.length}` };
      })();
    },
  });
}

type Message = Extract<WireEvent, { type: 'chat.message' }>;
type GoalLine = Extract<SystemLine, { type: 'goal' }>;

const messagesOf = (events: readonly WireEvent[], chatId: string): Message[] =>
  events.filter((e): e is Message => e.type === 'chat.message' && e.chatId === chatId);

const goalLines = (messages: readonly Message[]): GoalLine[] =>
  messages.flatMap((m) => {
    const line = m.role === 'system' ? lineOf(m) : null;
    return line?.type === 'goal' ? [line] : [];
  });

/** The rows a surface draws from these messages alone: the live ones and a reload must agree. */
function rowsFrom(messages: readonly Message[]) {
  const sorted = [...messages].sort((a, b) => a.seq - b.seq);
  const applied = applyEvents(emptyRows(), sorted, { lastUpdated: 0 });
  expect(applied.problems).toEqual([]);
  return rowsOf(applied.state);
}

describe('e2e goal set over the real server↔host path', () => {
  it('judges at each stop, advances on complete, and only records a waiting verdict', async () => {
    const judged: SdkRunOptions[] = [];
    h = await startHarness({
      wrapSdk: judgedBy(
        [
          { outcome: 'not_complete', message: 'Write the report.' },
          { outcome: 'complete' },
          { outcome: 'waiting', message: 'Approve the release' },
        ],
        judged,
      ),
    });
    const jwt = await h.mintSurface('goal-1');
    const client = await h.connectSurface('goal-1b');
    const events = record(client, ['chat.state', 'chat.message']);

    const spawned = await h.built.app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { hostId: h.hostId, folder: h.folder },
    });
    const chatId = (spawned.json() as { chatId: string }).chatId;
    client.send({ type: 'chat.focus_change', chatId });
    await until(() => h!.daemon.chatState.get(chatId) !== undefined, 5000, 'chat created');

    const set = await h.built.app.inject({
      method: 'POST',
      url: `/api/chats/${chatId}/goal`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { goals: GOALS },
    });
    expect(set.statusCode).toBe(200);
    await until(
      () => goalLines(messagesOf(events, chatId)).some((l) => l.kind === 'started'),
      5000,
      'first goal started',
    );

    h.sdk.enqueue([{ type: 'assistant', content: 'Starting on it', sessionId: 's1' }]);
    h.sdk.enqueue([{ type: 'assistant', content: 'The report is written', sessionId: 's1' }]);
    h.sdk.enqueue([{ type: 'assistant', content: 'Ready to ship once approved', sessionId: 's1' }]);
    client.send({ type: 'chat.input', chatId, message: 'go', localId: 'L1' });

    const lastSet = () =>
      [...events]
        .reverse()
        .find(
          (e): e is Extract<WireEvent, { type: 'chat.state' }> =>
            e.type === 'chat.state' && e.chatId === chatId && e.goalSet != null,
        )?.goalSet;
    await until(() => lastSet()?.phase === 'waiting', 20000, 'the second goal to be waiting');
    await new Promise((r) => setTimeout(r, 500));

    expect(judged).toHaveLength(3);

    const messages = messagesOf(events, chatId);
    const lines = goalLines(messages);
    expect(lines.map((l) => `${l.kind}:${l.index}`)).toEqual([
      'started:0',
      'checked:0',
      'met:0',
      'started:1',
      'checked:1',
    ]);
    // `started` carries what the agent was told, and nothing else says it again.
    const started = lines.filter((l) => l.kind === 'started');
    expect(started[0]?.title).toBe('Write the report');
    expect(started[0]?.told).toBeTruthy();
    expect(lines.find((l) => l.kind === 'checked' && l.index === 1)).toMatchObject({
      verdict: 'waiting',
      message: 'Approve the release',
    });

    // Each goal turn's trigger line names its step; the goal line beside it is the row.
    const triggers = messages.flatMap((m) => {
      const line = m.role === 'user' ? lineOf(m) : null;
      return line?.type === 'trigger' && line.source === 'goal' ? [{ m, line }] : [];
    });
    expect(triggers.map((t) => t.m.goalTrigger?.kind).filter(Boolean)).toEqual([
      'continue',
      'started',
    ]);
    for (const t of triggers) {
      expect(t.line.step).toBe(t.m.goalTrigger?.kind);
      expect(isQuietLine(t.line)).toBe(true);
    }
    const startedTurn = triggers.find((t) => t.line.step === 'started');
    expect(startedTurn?.m.content).toContain('Ship it');
    // The second goal's `started` line says the same thing the agent was sent.
    expect(started[1]?.told).toContain('Ship it');

    // No row for a nudge turn: only the goal lines and the person's own message show.
    const live = rowsFrom(messages);
    expect(JSON.stringify(live)).not.toContain(startedTurn!.m.content);
    expect(live.some((r) => r.kind === 'lines')).toBe(true);

    const final = lastSet()!;
    expect(final.current).toBe(1);
    expect(final.goals[0]!.complete).toBe(true);
    expect(final.goals[1]!.judgeChatId).not.toBeNull();
    expect(h.sdk.lastOptions()?.prompt?.toString()).not.toContain('Approve the release');

    // A reload reads the same story back.
    await h.restartHost();
    const res = await h.built.app.inject({
      method: 'GET',
      url: `/api/chats/${chatId}/history?since=0`,
      headers: { authorization: `Bearer ${jwt}` },
    });
    expect(res.statusCode).toBe(200);
    const reloaded = messagesOf((res.json() as { events: WireEvent[] }).events, chatId);
    expect(goalLines(reloaded)).toEqual(lines);
    expect(rowsFrom(reloaded)).toEqual(live);
  }, 40000);

  it('does not judge a chat whose last turn ended in error', async () => {
    const judged: SdkRunOptions[] = [];
    h = await startHarness({
      wrapSdk: (mock) => ({
        run: (o) => {
          if (o.answerTool) judged.push(o);
          return (async function* (): AsyncGenerator<never> {
            void mock;
            throw new Error('the provider fell over');
          })();
        },
      }),
    });
    const jwt = await h.mintSurface('goal-3');
    const client = await h.connectSurface('goal-3b');
    const events = record(client, ['chat.state', 'chat.message']);
    const spawned = await h.built.app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { hostId: h.hostId, folder: h.folder },
    });
    const chatId = (spawned.json() as { chatId: string }).chatId;
    client.send({ type: 'chat.focus_change', chatId });
    await until(() => h!.daemon.chatState.get(chatId) !== undefined, 5000, 'chat created');
    await h.built.app.inject({
      method: 'POST',
      url: `/api/chats/${chatId}/goal`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { goals: GOALS },
    });
    client.send({ type: 'chat.input', chatId, message: 'go', localId: 'L1' });
    await until(
      () => h!.daemon.chatState.get(chatId)?.activity === 'errored',
      10000,
      'the turn fails',
    );
    await new Promise((r) => setTimeout(r, 1500));
    expect(judged).toHaveLength(0);
    expect(messagesOf(events, chatId).some((m) => m.goalTrigger?.kind === 'continue')).toBe(false);
  }, 30000);
});
