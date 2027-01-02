// Dev-harness chats for the goal UI (spec/04 § Goals): one per state the goal
// and the timeline rows draw. Seeded through the real reducer.

import type { GoalMark, GoalSetView, GoalView } from '@patch/wire';
import { type RowInput, useChatStore } from '@patch/client';

const MINUTE = 60_000;

function item(id: string, text: string, mark: GoalMark) {
  return { id, text, mark, note: '' };
}

function goal(id: string, title: string, items: GoalView['items'], complete = false): GoalView {
  return { id, title, instructions: '', items, judgeChatId: null, complete };
}

function set(overrides: Partial<GoalSetView> & Pick<GoalSetView, 'goals' | 'phase'>): GoalSetView {
  return { current: 0, lastCheck: null, startedAt: Date.now() - 4 * MINUTE, ...overrides };
}

/** One goal being worked on: the row the task-bar and status-list chats carry. */
export const workingGoal = (title = 'Get the search index rebuilding nightly'): GoalSetView =>
  set({
    phase: 'working',
    goals: [
      goal('g1', title, [
        item('i1', 'Nightly job scheduled', 'open'),
        item('i2', 'Test run passes', 'open'),
      ]),
    ],
  });

const sequence = (): GoalSetView =>
  set({
    phase: 'waiting',
    goals: [
      goal('g1', 'Cadence in-chat calls designed, and I have approved the Pad', [
        item('c1', 'Call screens published as a Pad', 'done'),
        item('c2', 'My answers to the open questions', 'open'),
        item('c3', 'I approve the Pad', 'open'),
      ]),
      goal('g2', 'Cadence in-chat calls built and live on dev7', [
        item('c4', 'PLTFND ticket created and In Progress', 'open'),
        item('c5', 'Deployed to dev7 and tested end to end', 'open'),
      ]),
    ],
  });

const met = (): GoalSetView =>
  set({
    phase: 'complete',
    endedAt: Date.now() - MINUTE,
    goals: [goal('g1', 'Release the APK', [item('i1', 'APK published', 'done')], true)],
  });

/** Forty steps with the thirtieth being worked on, each with lines under it. */
const long = (): GoalSetView =>
  set({
    phase: 'working',
    current: 29,
    goals: Array.from({ length: 40 }, (_, g) =>
      goal(
        `g${g}`,
        `Step ${g + 1}`,
        [0, 1].map((i) => item(`g${g}i${i}`, `Part ${i + 1}`, g < 29 ? 'done' : 'open')),
        g < 29,
      ),
    ),
  });

/** The Ember sync goal: two steps done, the third sent back by its review, two to come, one of them several levels deep. */
const ember = (overrides: Partial<GoalSetView> = {}): GoalSetView =>
  set({
    phase: 'working',
    current: 2,
    lastCheck: {
      at: Date.now() - 20 * MINUTE,
      result: 'not_complete',
      message: 'WidgetSync still keeps a retry timer.',
    },
    goals: [
      goal('e1', 'Plan the refactor in parts', [], true),
      goal('e2', 'Server part: numbered states, one change rule', [], true),
      {
        ...goal('e3', 'Android part', [
          item('a1', 'Move the store to numbered states', 'done'),
          { ...item('a2', 'Remove the retry timer', 'open'), doing: true },
          item('a3', 'Split Widgets.kt', 'open'),
        ]),
        judgeChatId: 'chat_judge_e3',
      },
      goal('e4', 'Update the changelog', [
        item('b1', 'What changed for people using the widget', 'open'),
        { ...item('b2', 'Known problems', 'open'), depth: 2 },
      ]),
      goal(
        'e5',
        'Installed and working on my phone. Leave it running overnight, then open the widget in the morning and compare it with the server.\nWrite down anything that differs.',
        [],
      ),
    ],
    ...overrides,
  });

const base = {
  hostId: 'd1',
  permissionMode: 'auto' as const,
  folder: '/home/tom/projects/bus',
  status: 'active' as const,
  pinned: false,
  pinnedAt: null,
  disabled: false,
  lastUpdated: 0,
  lastActivityAt: 0,
};

export const GOAL_ROWS: RowInput[] = [
  {
    ...base,
    chatId: 'chat_goal_ember',
    name: 'Ember widget sync',
    chatStatus: { state: 'idle', since: 0 },
    goalSet: ember(),
  },
  {
    ...base,
    chatId: 'chat_goal_ember_waiting',
    name: 'Ember waiting',
    chatStatus: { state: 'idle', since: 0 },
    goalSet: ember({
      phase: 'waiting',
      waitingForYou: true,
      lastCheck: { at: Date.now(), result: 'waiting', message: 'approve the release' },
    }),
  },
  {
    ...base,
    chatId: 'chat_goal_ember_reviewing',
    name: 'Ember reviewing',
    chatStatus: { state: 'idle', since: 0 },
    goalSet: ember({ reviewing: true }),
  },
  {
    ...base,
    chatId: 'chat_goal_all',
    name: 'Ember complete',
    chatStatus: { state: 'idle', since: 0 },
    goalSet: ember({
      phase: 'complete',
      current: 5,
      goals: ember().goals.map((g) => ({ ...g, complete: true })),
    }),
  },
  {
    ...base,
    chatId: 'chat_goal_sequence',
    name: 'cadence-calls',
    chatStatus: { state: 'waiting_for_user', since: 0, waitingOn: 'question' },
    goalSet: sequence(),
    // Only on its own page, so the Inbox's card list stays the fixed set the decision specs count.
    decisions:
      new URLSearchParams(globalThis.location?.search).get('chat') === 'chat_goal_sequence'
        ? [
            {
              id: 'd-todo',
              kind: 'todo' as const,
              title: 'Things only you can do',
              context: 'Tick each as you finish it; I carry on as you go.',
              items: [
                { id: 'i1', text: 'Answer the six open questions', done: false },
                { id: 'i2', text: 'Approve the Pad', done: false },
              ],
              createdAt: 1,
            },
          ]
        : [],
  },
  {
    ...base,
    chatId: 'chat_goal_met',
    name: 'apk-release',
    chatStatus: { state: 'idle', since: 0 },
    goalSet: met(),
  },
  { ...base, chatId: 'chat_goal_none', name: 'no-goal', chatStatus: { state: 'idle', since: 0 } },
  {
    ...base,
    chatId: 'chat_goal_long',
    name: 'long-goal',
    chatStatus: { state: 'idle', since: 0 },
    goalSet: long(),
  },
  {
    ...base,
    chatId: 'chat_goal_open',
    name: 'open-goal',
    chatStatus: { state: 'idle', since: 0 },
    goalSet: workingGoal(),
  },
];

function goalLine(chatId: string, seq: number, line: Record<string, unknown>): void {
  useChatStore.getState().applyEvent({
    type: 'chat.message',
    chatId,
    role: 'system',
    content: '',
    seq,
    line: {
      type: 'goal',
      index: 2,
      goals: 5,
      title: 'Android part',
      done: 2,
      total: 4,
      ...line,
    },
  } as never);
}

function say(chatId: string, seq: number, content: string): void {
  useChatStore
    .getState()
    .applyEvent({ type: 'chat.message', chatId, role: 'assistant', content, seq });
}

function seedEmber(): void {
  const chatId = 'chat_goal_ember';
  say(chatId, 0, 'Here is the plan in five parts.');
  goalLine(chatId, 1, {
    kind: 'met',
    index: 1,
    title: 'Server part: numbered states, one change rule',
    judgeChatId: 'chat_judge_e2',
  });
  goalLine(chatId, 2, { kind: 'started' });
  say(chatId, 3, 'The Android part was finished earlier. All 25 widget tests pass.');
  goalLine(chatId, 4, {
    kind: 'checked',
    verdict: 'not_complete',
    message: 'WidgetSync still keeps a retry timer. Remove it.',
    judgeChatId: 'chat_judge_e3',
  });
  say(chatId, 5, 'Removed the retry timer. A release is building.');
  goalLine(chatId, 6, {
    kind: 'checked',
    verdict: 'waiting',
    message: 'For the 15:00 wake to install the release',
    judgeChatId: 'chat_judge_e3',
  });
  const all = 'chat_goal_all';
  say(all, 0, 'Verified on the Pixel: the widget tracks the server through a restart.');
  goalLine(all, 1, {
    kind: 'met',
    index: 4,
    title: 'Installed and working on my phone',
    last: { goals: 5, elapsedMs: 372 * MINUTE },
    judgeChatId: 'chat_judge_e5',
  });
}

export function seedGoalChats(): void {
  seedEmber();
  const { applyEvent } = useChatStore.getState();
  const chatId = 'chat_goal_sequence';
  applyEvent({
    type: 'chat.message',
    chatId,
    role: 'user',
    content: 'Design the in-chat calls.',
    seq: 0,
  });
  applyEvent({
    type: 'chat.message',
    chatId: chatId,
    role: 'system',
    content: '',
    seq: 1,
    line: {
      type: 'goal',
      kind: 'started',
      index: 0,
      title: 'Cadence in-chat calls designed',
      done: 0,
      total: 3,
      told: 'Your goal: Cadence in-chat calls designed, and I have approved the Pad.',
    },
  });
  applyEvent({
    type: 'chat.message',
    chatId,
    role: 'assistant',
    content: 'I have published the call screens as a Pad and listed the six open questions.',
    seq: 2,
  });
  applyEvent({
    type: 'chat.message',
    chatId: chatId,
    role: 'system',
    content: '',
    seq: 3,
    line: {
      type: 'goal',
      kind: 'checked',
      index: 0,
      title: 'Cadence in-chat calls designed',
      done: 1,
      total: 3,
      verdict: 'not_complete',
      message: 'The open questions are not answered yet.',
    },
  });
  applyEvent({
    type: 'chat.message',
    chatId: 'chat_goal_met',
    role: 'user',
    content: 'Release the APK.',
    seq: 0,
  });
  applyEvent({
    type: 'chat.message',
    chatId: 'chat_goal_met',
    role: 'system',
    content: '',
    seq: 1,
    line: {
      type: 'goal',
      kind: 'met',
      index: 0,
      title: 'Release the APK',
      done: 1,
      total: 1,
    },
  });
}
