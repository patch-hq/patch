// A goal set run end to end (spec/04 § Goals): REAL server + REAL host over the
// REAL link, set through the route a surface uses. Only the SDK and the judge's
// model call are scripted. The judge runs once per stop, never on a timer: a
// not-met ruling sends the agent back, a met one starts the next goal, and a
// needs-you mark holds the chat for the user with no nudge.

import { describe, it, expect, afterEach } from 'vitest';
import type { GoalSetInput, WireEvent } from '@patch/wire';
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
    const events = record(client, ['chat.state', 'chat.goal_event', 'chat.message']);

    const spawned = await h.built.app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { hostId: h.hostId, folder: h.folder },
    });
    const chatId = (spawned.json() as { chatId: string }).chatId;
    await until(() => h!.daemon.chatState.get(chatId) !== undefined, 5000, 'chat created');

    const set = await h.built.app.inject({
      method: 'POST',
      url: `/api/chats/${chatId}/goal`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { goals: GOALS },
    });
    expect(set.statusCode).toBe(200);
    await until(
      () => events.some((e) => e.type === 'chat.goal_event' && e.kind === 'started'),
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

    const goalEvents = events.filter(
      (e): e is Extract<WireEvent, { type: 'chat.goal_event' }> => e.type === 'chat.goal_event',
    );
    expect(goalEvents.map((e) => `${e.kind}:${e.index}`)).toEqual([
      'started:0',
      'checked:0',
      'met:0',
      'checked:1',
    ]);

    const triggers = events
      .filter((e): e is Extract<WireEvent, { type: 'chat.message' }> => e.type === 'chat.message')
      .map((e) => e.goalTrigger?.kind)
      .filter(Boolean);
    expect(triggers).toEqual(['continue', 'started']);
    const startedTurn = events.find(
      (e): e is Extract<WireEvent, { type: 'chat.message' }> =>
        e.type === 'chat.message' && e.goalTrigger?.kind === 'started',
    );
    expect(startedTurn?.content).toContain('Ship it');

    const final = lastSet()!;
    expect(final.current).toBe(1);
    expect(final.goals[0]!.items.every((i) => i.mark === 'done')).toBe(true);
    expect(final.goals[1]!.items[0]!.mark).toBe('needs_you');
    expect(h.sdk.lastOptions()?.prompt?.toString()).not.toContain('Approve the release');
  }, 30000);
});
