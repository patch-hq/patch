// Dev-harness chats for the goal UI (spec/04 § Goals): one per state the goal row,
// the Needs-you card and the timeline rows draw. Seeded through the real reducer.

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

const long = (): GoalSetView =>
  set({
    phase: 'working',
    goals: ['Spec written', 'Built and deployed', 'Verified end to end'].map((title, g) =>
      goal(
        `g${g}`,
        title,
        Array.from({ length: 4 }, (_, i) =>
          item(`g${g}i${i}`, `${title}: step ${i + 1}`, g === 0 && i < 2 ? 'done' : 'open'),
        ),
      ),
    ),
  });

/** The Ember sync set: two goals done, the third being worked on with a judge's note, one to come. */
const ember = (overrides: Partial<GoalSetView> = {}): GoalSetView =>
  set({
    phase: 'working',
    current: 2,
    lastCheck: {
      at: Date.now() - 20 * MINUTE,
      result: 'not_complete',
      message: 'Widgets.kt is still one file.',
    },
    goals: [
      goal('e1', 'Plan the Ember sync refactor in parts', [], true),
      goal('e2', 'Server part done', [], true),
      {
        ...goal('e3', 'Android part done', [
          item('a1', 'Highest-number-wins store', 'done'),
          item('a2', 'Widget tests pass', 'done'),
          { ...item('a3', 'Fewer timers', 'open'), note: 'Retry timer left in WidgetSync' },
          item('a4', 'Widgets.kt split', 'open'),
        ]),
        judgeChatId: 'chat_judge_e3',
      },
      goal('e4', 'Verified for real and cleaned up', []),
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
    goalSet: ember({ phase: 'waiting' }),
  },
  {
    ...base,
    chatId: 'chat_goal_ember_failed',
    name: 'Ember failed',
    chatStatus: { state: 'idle', since: 0 },
    goalSet: ember({ phase: 'check_failed' }),
  },
  {
    ...base,
    chatId: 'chat_goal_all',
    name: 'Ember complete',
    chatStatus: { state: 'idle', since: 0 },
    goalSet: ember({ phase: 'complete', current: 4 }),
  },
  {
    ...base,
    chatId: 'chat_goal_sequence',
    name: 'cadence-calls',
    chatStatus: { state: 'waiting_for_user', since: 0, waitingOn: 'question' },
    goalSet: sequence(),
    // Only on its own page, so the Waiting page's card list stays the fixed set the decision specs count.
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
      goals: 4,
      title: 'Android part done',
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
  say(chatId, 0, 'Here is the plan in four parts.');
  goalLine(chatId, 1, {
    kind: 'met',
    index: 1,
    title: 'Server part done',
    items: ['Numbered states on the server', 'One change rule', 'Every push logged'],
    judgeChatId: 'chat_judge_e2',
  });
  goalLine(chatId, 2, {
    kind: 'started',
    title: 'Android part done: highest-number-wins store, fewer timers, Widgets.kt split',
  });
  say(chatId, 3, 'The Android part was finished earlier. All 25 widget tests pass.');
  goalLine(chatId, 4, {
    kind: 'checked',
    verdict: 'not_complete',
    message:
      'Widgets.kt is still one file and WidgetSync keeps a retry timer. Split it and remove the timer.',
    judgeChatId: 'chat_judge_e3',
  });
  say(chatId, 5, 'Split Widgets.kt and removed the retry timer. A release is building.');
  goalLine(chatId, 6, {
    kind: 'checked',
    verdict: 'waiting',
    message: 'For the 15:00 wake to install the release',
    judgeChatId: 'chat_judge_e3',
  });
  say(chatId, 7, 'Installed 1.0.41 on the Fairphone.');
  goalLine(chatId, 8, { kind: 'checked', verdict: 'failed', judgeChatId: 'chat_judge_e3' });
  const all = 'chat_goal_all';
  say(all, 0, 'Verified on the Pixel: the widget tracks the server through a restart.');
  goalLine(all, 1, {
    kind: 'met',
    index: 3,
    title: 'Verified for real and cleaned up',
    last: { goals: 4, elapsedMs: 372 * MINUTE },
    judgeChatId: 'chat_judge_e4',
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
