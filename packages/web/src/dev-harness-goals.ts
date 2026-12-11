// Dev-harness chats for the goal UI (spec/04 § Goals): one per state the goal row,
// the Needs-you card and the timeline rows draw. Seeded through the real reducer.

import type { GoalMark, GoalSetView, GoalView } from '@patch/wire';
import { useChatStore } from './stores/chatStore.js';
import type { RowInput } from './stores/chat/rows.js';

const MINUTE = 60_000;

function item(id: string, text: string, mark: GoalMark, source: 'user' | 'judge') {
  return { id, text, source, mark, note: '' };
}

function goal(
  id: string,
  kind: GoalView['kind'],
  text: string,
  items: GoalView['items'],
  outcome: GoalView['outcome'] = null,
): GoalView {
  return { id, kind, text, title: kind === 'prose' ? text : null, items, outcome };
}

function set(overrides: Partial<GoalSetView> & Pick<GoalSetView, 'goals' | 'phase'>): GoalSetView {
  return {
    strictness: 'review',
    checkInEvery: null,
    remindEvery: null,
    current: 0,
    checks: 1,
    startedAt: Date.now() - 4 * MINUTE,
    ...overrides,
  };
}

/** One goal being worked on: the row the task-bar and status-list chats carry. */
export const workingGoal = (text = 'Get the search index rebuilding nightly'): GoalSetView =>
  set({
    phase: 'working',
    goals: [
      goal('g1', 'prose', text, [
        item('i1', 'Nightly job scheduled', 'open', 'judge'),
        item('i2', 'Test run passes', 'open', 'judge'),
      ]),
    ],
  });

const sequence = (): GoalSetView =>
  set({
    phase: 'needs_you',
    goals: [
      goal('g1', 'checklist', 'Cadence in-chat calls designed, and I have approved the Pad', [
        item('c1', 'Call screens published as a Pad', 'done', 'user'),
        item('c2', 'My answers to the open questions', 'needs_you', 'user'),
        item('c3', 'I approve the Pad', 'open', 'user'),
      ]),
      goal('g2', 'prose', 'Cadence in-chat calls built and live on dev7', [
        item('c4', 'PLTFND ticket created and In Progress', 'open', 'judge'),
        item('c5', 'Deployed to dev7 and tested end to end', 'open', 'judge'),
      ]),
    ],
  });

const met = (): GoalSetView =>
  set({
    phase: 'met',
    endedAt: Date.now() - MINUTE,
    current: 1,
    checks: 3,
    goals: [
      goal('g1', 'prose', 'Release the APK', [item('i1', 'APK published', 'done', 'judge')], 'met'),
    ],
  });

const long = (): GoalSetView =>
  set({
    phase: 'working',
    goals: ['Spec written', 'Built and deployed', 'Verified end to end'].map((title, g) =>
      goal(
        `g${g}`,
        'checklist',
        title,
        Array.from({ length: 4 }, (_, i) =>
          item(`g${g}i${i}`, `${title}: step ${i + 1}`, g === 0 && i < 2 ? 'done' : 'open', 'user'),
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
      ask: { question: 'Did you review the Pad?', answer: 'Not yet, answering now.' },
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
