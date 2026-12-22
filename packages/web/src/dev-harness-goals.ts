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

const QUESTIONS = [
  'Video or audio only?',
  'LiveKit Cloud or self-hosted?',
  'Which voice model?',
  'Where transcripts are stored',
  'Who can join a call',
  'When the agent speaks',
];

export const GOAL_ROWS: RowInput[] = [
  {
    ...base,
    chatId: 'chat_goal_sequence',
    name: 'cadence-calls',
    chatStatus: { state: 'waiting_for_user', since: 0 },
    goalSet: sequence(),
    statusKind: 'question',
    statusDeclared: true,
    statusSummary: 'Six questions to answer',
    statusItems: QUESTIONS,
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

export function seedGoalChats(): void {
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
