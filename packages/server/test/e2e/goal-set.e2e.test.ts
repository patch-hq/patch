// A goal set run end to end (spec/04 § Goals): REAL server + REAL host over the
// REAL link, set through the route a surface uses. Only the SDK and the judge's
// model call are scripted. The judge runs once per stop, never on a timer: a
// not-met ruling sends the agent back, a met one starts the next goal, and a
// needs-you mark holds the chat for the user with no nudge.

import { describe, it, expect, afterEach } from 'vitest';
import type { GoalSetInput, SystemLine, WireEvent } from '@patch/wire';
import { applyEvents, emptyRows, isQuietLine, lineOf, rowsOf } from '@patch/wire/rows';
import type { GoalEvalInput } from '../../../host/src/goalEvalTypes.js';
import type { Ruling } from '../../../host/src/chat/goalRuling.js';
import { startHarness, record, until, type E2EHarness } from './harness.js';

let h: E2EHarness | undefined;
afterEach(async () => {
  if (h) await h.close();
  h = undefined;
});

const GOALS: GoalSetInput = {
  goals: [
    { id: 'g1', kind: 'prose', text: 'Write the report', items: [] },
    {
      id: 'g2',
      kind: 'checklist',
      text: 'Ship it',
      items: [{ id: 'i1', text: 'Release approved' }],
    },
  ],
  strictness: 'trust',
  checkInEvery: null,
  remindEvery: null,
};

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
  it('judges at each stop, advances on met, and waits on the user for a needs-you mark', async () => {
    const judged: GoalEvalInput[] = [];
    const rulings: Array<(input: GoalEvalInput) => Ruling> = [
      () => ({
        items: [{ text: 'Report written', mark: 'open', note: 'Not written yet' }],
        reason: 'Write the report.',
        needsYou: [],
      }),
      (input) => ({
        items: [{ id: input.goals[0]!.items[0]!.id, mark: 'done', note: 'Written' }],
        reason: 'Done.',
        needsYou: [],
      }),
      () => ({
        items: [{ id: 'i1', mark: 'needs_you', note: 'Only the user can approve' }],
        reason: 'Waiting on approval.',
        needsYou: ['Approve the release'],
      }),
    ];
    h = await startHarness({
      evaluateGoal: async (input) => {
        judged.push(input);
        const next = rulings[judged.length - 1];
        if (!next) throw new Error(`unexpected judgement ${judged.length}`);
        return next(input);
      },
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
    await until(() => lastSet()?.phase === 'needs_you', 20000, 'second goal needs the user');
    await new Promise((r) => setTimeout(r, 500));

    expect(judged).toHaveLength(3);
    expect(judged.map((j) => j.current)).toEqual([0, 0, 1]);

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
    const rowText = JSON.stringify(live);
    expect(rowText).not.toContain(startedTurn!.m.content);
    expect(live.some((r) => r.kind === 'lines')).toBe(true);

    const final = lastSet()!;
    expect(final.current).toBe(1);
    expect(final.goals[0]!.items.every((i) => i.mark === 'done')).toBe(true);
    expect(final.goals[1]!.items[0]!.mark).toBe('needs_you');
    expect(h.sdk.lastOptions()?.prompt?.toString()).not.toContain('Approve the release');

    // A reload reads the same story back: after the host restarts, the history a new surface
    // fetches folds to the same rows and the same goal lines as the live stream did.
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

  // The two cases below depend on the host's judge behaviour (PORT-PLAN §7 answers 1 and 5):
  // they are written against that design and cannot pass until goals-main-host lands.
  it('does not declare a report when the judge says the agent is off track; the reason rides the nudge', async () => {
    h = await startHarness({
      evaluateGoal: async () => ({
        items: [{ text: 'Report written', mark: 'open', note: 'Not yet' }],
        reason: 'Write the report.',
        needsYou: [],
        onTrack: 'off_track',
        onTrackReason: 'Working on the wrong file',
      }),
    });
    const jwt = await h.mintSurface('goal-2');
    const client = await h.connectSurface('goal-2b');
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
    h.sdk.enqueue([{ type: 'assistant', content: 'Working', sessionId: 's1' }]);
    h.sdk.enqueue([{ type: 'assistant', content: 'Still working', sessionId: 's1' }]);
    client.send({ type: 'chat.input', chatId, message: 'go', localId: 'L1' });
    const nudge = (): Message | undefined =>
      messagesOf(events, chatId).find((m) => m.goalTrigger?.kind === 'continue');
    await until(() => nudge() !== undefined, 20000, 'the not-met nudge');
    expect(nudge()!.content).toMatch(/off track/i);
    expect(nudge()!.content).toContain('Working on the wrong file');
    const states = events.filter(
      (e): e is Extract<WireEvent, { type: 'chat.state' }> =>
        e.type === 'chat.state' && e.chatId === chatId,
    );
    expect(states.some((e) => e.goalSet?.phase === 'needs_you')).toBe(false);
  }, 30000);

  it('does not judge a chat whose last turn ended in error', async () => {
    const judged: GoalEvalInput[] = [];
    h = await startHarness({
      evaluateGoal: async (input) => {
        judged.push(input);
        throw new Error('the judge must not run after a failed turn');
      },
      wrapSdk: () => ({
        run: () =>
          (async function* (): AsyncGenerator<never> {
            throw new Error('the provider fell over');
          })(),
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
