// What the user may want to know about this chat, each a pure builder from the chat's facts to one status item.

import React from 'react';
import {
  AlarmClock,
  Archive,
  Bell,
  Clock,
  EyeOff,
  Info,
  LayoutTemplate,
  ListChecks,
  MessageSquareShare,
  Target,
  Zap,
} from 'lucide-react-native';
import {
  creditPause,
  creditPauseText,
  describeReminderEvery,
  formatWakeAt,
  goalPausedByStop,
} from '@patch/wire';
import {
  isHidden,
  isSnoozed,
  type ChatRow,
  type ProviderContextEntry,
} from '../../../stores/types';
import type { ArtifactRow } from '../../../lib/artifacts';
import { cancelWake, planOf, todoSummary, writeGoal, writeReminder } from '../../../lib/chatMeta';
import { formatWakeCountdown } from '../../../lib/snooze';
import { showHiddenChat, toggleArchive, unsnoozeChat } from '../../ChatLongPressSheet';
import { ContextDisclosure } from '../../ContextDisclosure';
import { ArtifactsDetail } from './details/ArtifactsDetail';
import { GoalDetail } from './details/GoalDetail';
import { TasksDetail } from './details/TasksDetail';
import { TextDetail } from './details/TextDetail';
import { WakeDetail } from './details/WakeDetail';
import type { StatusItem } from './types';

/** Everything the builders read, gathered once by `useAboutItems`. */
export interface AboutContext {
  row: ChatRow;
  /** Task text queued in the draft, and whether "Add tasks" has summoned the list. */
  queuedTasks: number;
  hasTaskDraft: boolean;
  tasksSummoned: boolean;
  /** "Set goal…" has summoned the goal row, shown empty when there is no goal. */
  goalSummoned: boolean;
  artifacts: ArtifactRow[];
  openArtifact: (a: ArtifactRow) => void;
  parentName: string | null;
  jobLabel: string;
  providerContext: Record<string, ProviderContextEntry> | undefined;
  contextVerbosity: string;
  navigate: (path: string) => void;
}

type Builder = (ctx: AboutContext) => StatusItem | null;

const goal: Builder = ({ row, goalSummoned }) => {
  const text = row.goal?.trim() ?? '';
  if (text === '' && !goalSummoned) return null;
  const follow = planOf(row).then.length;
  return {
    id: 'goal',
    tier: 'about',
    icon: Target,
    summary: text === '' ? 'Set goal…' : follow > 0 ? `${text} · ${follow} to follow` : text,
    ...(goalPausedByStop(row.chatStatus) ? { warn: true } : {}),
    detail: React.createElement(GoalDetail, { row, goal: text }),
    actions:
      text === ''
        ? []
        : [
            {
              id: 'clear',
              label: 'Clear goal',
              danger: true,
              onPress: () => void writeGoal(row.chatId, null),
            },
          ],
    testID: 'status-goal',
  };
};

/** An empty list still shows while "Add tasks" has summoned it or a draft is queued. */
const tasks: Builder = ({ row, queuedTasks, hasTaskDraft, tasksSummoned }) => {
  const todos = row.todos;
  if (todos.length === 0 && !tasksSummoned && !hasTaskDraft) return null;
  const { head, done } = todoSummary(todos);
  const text = todos.length === 0 ? 'Add tasks' : (head ?? 'All tasks done');
  return {
    id: 'tasks',
    tier: 'about',
    icon: ListChecks,
    count: todos.length > 0 ? `${done}/${todos.length}` : undefined,
    summary: queuedTasks > 0 ? `${text} · ${queuedTasks} queued` : text,
    detail: React.createElement(TasksDetail, { row }),
    testID: 'status-tasks',
  };
};

const artifacts: Builder = ({ artifacts: list, openArtifact }) => {
  if (list.length === 0) return null;
  const newest = list[0]!;
  const one = list.length === 1;
  return {
    id: 'artifacts',
    tier: 'about',
    icon: LayoutTemplate,
    count: String(list.length),
    summary: one ? newest.title : `${newest.title} +${list.length - 1} more`,
    onPress: one ? () => openArtifact(newest) : undefined,
    detail: one
      ? undefined
      : React.createElement(ArtifactsDetail, { artifacts: list, onOpen: openArtifact }),
    testID: 'status-artifacts',
  };
};

const reminder: Builder = ({ row }) => {
  const text = row.reminder;
  if (text == null || text.trim() === '') return null;
  const every = row.reminderEvery;
  return {
    id: 'reminder',
    tier: 'about',
    icon: Bell,
    summary: text,
    clock: every != null ? () => describeReminderEvery(every) : undefined,
    detail: React.createElement(TextDetail, { text, testID: 'reminder-full-text' }),
    actions: [
      {
        id: 'clear',
        label: 'Clear reminder',
        danger: true,
        onPress: () => void writeReminder(row.chatId, null),
      },
    ],
    testID: 'status-reminder',
  };
};

/** A pending self-wake is a scheduled future turn, so it is never invisible. */
const wake: Builder = ({ row }) => {
  const pending = row.pendingWake ?? null;
  if (!pending) return null;
  const pause = creditPause(row);
  return {
    id: 'wake',
    tier: 'about',
    icon: AlarmClock,
    warn: pause !== null,
    summary: pending.message,
    clock: (now) => {
      const note = pause === null ? '' : ` · paused · ${creditPauseText(pause, now)}`;
      return `${formatWakeCountdown(pending.fireAt - now)}${note}`;
    },
    detail: React.createElement(WakeDetail, { chatId: row.chatId, wake: pending }),
    actions: [
      {
        id: 'cancel',
        label: pending.every === undefined ? 'Cancel wake' : 'Stop loop',
        danger: true,
        onPress: () => void cancelWake(row.chatId),
      },
    ],
    testID: 'status-wake',
  };
};

const parent: Builder = ({ row, parentName, navigate }) => {
  const parentId = row.parentChatId ?? null;
  if (parentId === null) return null;
  return {
    id: 'parent',
    tier: 'about',
    icon: MessageSquareShare,
    summary: parentName !== null ? `Started by "${parentName}" chat` : 'Started by another chat',
    onPress: () => navigate(`/chats/${parentId}`),
    testID: 'status-parent',
  };
};

/** The job that created this chat. */
const job: Builder = ({ row, jobLabel, navigate }) => {
  const jobId = row.jobId ?? null;
  if (jobId === null) return null;
  return {
    id: 'job',
    tier: 'about',
    icon: Zap,
    summary: jobLabel,
    onPress: () => navigate(`/settings/job-editor?id=${jobId}`),
    testID: 'status-job',
  };
};

/** Claude Code's own provider-level context; its default open state is the account's verbosity. */
const context: Builder = ({ providerContext, contextVerbosity }) => {
  if (!providerContext || contextVerbosity === 'off') return null;
  const entries = Object.entries(providerContext).sort(([, a], [, b]) => a.firstSeq - b.firstSeq);
  return {
    id: 'context',
    tier: 'about',
    icon: Info,
    count: String(entries.length),
    summary: 'Provider context',
    detail: React.createElement(
      React.Fragment,
      null,
      entries.map(([providerType, entry]) =>
        React.createElement(ContextDisclosure, {
          key: providerType,
          testID: 'provider-context',
          summary: entry.count > 1 ? `${entry.label} ×${entry.count}` : entry.label,
          text: entry.text,
          defaultOpen: contextVerbosity === 'full',
        }),
      ),
    ),
    testID: 'status-context',
  };
};

const archived: Builder = ({ row }) =>
  row.status === 'archived'
    ? {
        id: 'archived',
        tier: 'about',
        icon: Archive,
        summary: 'Archived',
        actions: [{ id: 'unarchive', label: 'Unarchive', onPress: () => toggleArchive(row) }],
        testID: 'status-archived',
      }
    : null;

const hidden: Builder = ({ row }) =>
  isHidden(row)
    ? {
        id: 'hidden',
        tier: 'about',
        icon: EyeOff,
        summary: 'Hidden',
        actions: [{ id: 'show', label: 'Show', onPress: () => showHiddenChat(row.chatId) }],
        testID: 'status-hidden',
      }
    : null;

/** Derived from the clock, so a phone asleep through the wake time drops it on first paint. */
const snoozed: Builder = ({ row }) =>
  isSnoozed(row) && row.snoozedUntil !== null
    ? {
        id: 'snoozed',
        tier: 'about',
        icon: Clock,
        summary: `Snoozed until ${formatWakeAt(row.snoozedUntil)}`,
        actions: [{ id: 'unsnooze', label: 'Unsnooze', onPress: () => unsnoozeChat(row.chatId) }],
        testID: 'status-snoozed',
      }
    : null;

export const ABOUT_BUILDERS: readonly Builder[] = [
  goal,
  tasks,
  artifacts,
  reminder,
  wake,
  parent,
  job,
  context,
  archived,
  hidden,
  snoozed,
];

export function buildAboutItems(ctx: AboutContext): Array<StatusItem | null> {
  return ABOUT_BUILDERS.map((build) => build(ctx));
}
