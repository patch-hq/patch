// What the chat says about itself, as pure functions of the chat's facts. The wire's
// `describeChatStatus` decides what there is, in what order and which are chips; this adds what only
// the phone knows (provider context, a task draft, a summoned empty goal) and dresses each entry
// with its icon, detail and actions.

import React from 'react';
import {
  AlarmClock,
  Archive,
  Bell,
  EyeOff,
  Info,
  ListChecks,
  MessageSquareShare,
  Clock,
  Target,
  Zap,
  type LucideIcon,
} from 'lucide-react-native';
import {
  creditPause,
  creditPauseText,
  describeReminderEvery,
  GOAL_PHASE_LABEL,
  goalPosition,
  shortSpan,
  type AboutKind,
  type ChatStatusView,
} from '@patch/wire';
import { type ChatRow, type ProviderContextEntry, formatWakeCountdown } from '@patch/client';
import { cancelWake, writeGoal, writeReminder } from '../../../lib/chatMeta';
import { setChatHidden, toggleArchive, unsnoozeChat } from '../../../lib/chatRowActions';
import { ContextDisclosure } from '../../ContextDisclosure';
import { GoalRow } from '../../goal/GoalRow';
import { TasksDetail } from './details/TasksDetail';
import { TextDetail } from './details/TextDetail';
import { WakeDetail } from './details/WakeDetail';
import type { StatusItem } from './types';

/** Everything the builders read, gathered once by `useAboutContext`. */
export interface AboutContext {
  row: ChatRow;
  /** Task text queued in the draft; undefined when no draft is held. */
  queuedTasks: number | undefined;
  /** "Add tasks" has summoned the list. */
  tasksSummoned: boolean;
  parentName: string | null | undefined;
  jobName: string | null;
  providerContext: Record<string, ProviderContextEntry> | undefined;
  contextVerbosity: string;
  navigate: (path: string) => void;
}

type Kind = 'goal' | AboutKind | 'context';
/** One row the strip and sheet draw: the wire's entries plus the phone's own. */
export interface StatusEntry {
  kind: Kind;
  text: string;
  /** Beside the text: the goal's position, or tasks done of all. */
  count?: string | undefined;
  warn?: boolean | undefined;
}

const own = (kind: Kind, text: string, count?: string): StatusEntry => ({ kind, text, count });

/** The chat's goal and about entries, then what only the phone adds: the task list to summon and provider context. */
export function aboutEntries(ctx: AboutContext, view: ChatStatusView): StatusEntry[] {
  const { queuedTasks, tasksSummoned, providerContext, contextVerbosity } = ctx;
  const queued = queuedTasks ? ` · ${queuedTasks} queued` : '';
  const entries: StatusEntry[] = [
    ...(view.goal ? [{ kind: 'goal' as const, ...view.goal }] : []),
    ...view.about.map((e) => (e.kind === 'tasks' ? { ...e, text: e.text + queued } : e)),
  ];
  if (!entries.some((e) => e.kind === 'tasks') && (tasksSummoned || queuedTasks !== undefined)) {
    entries.splice(view.goal ? 1 : 0, 0, own('tasks', `Add tasks${queued}`));
  }
  if (providerContext && contextVerbosity !== 'off') {
    entries.push(own('context', 'Provider context', String(Object.keys(providerContext).length)));
  }
  return entries;
}

type Dress = Pick<StatusItem, 'icon'> &
  Partial<Pick<StatusItem, 'detail' | 'actions' | 'onPress' | 'clock' | 'kind' | 'testID'>>;

const dress = (icon: LucideIcon, testID: string, rest: Partial<Dress> = {}): Dress => ({
  icon,
  testID,
  ...rest,
});

const DRESS: Record<Kind, (ctx: AboutContext) => Dress> = {
  goal: ({ row }) => {
    const set = row.goalSet;
    if (!set) throw new Error('the goal entry needs the chat to have a goal set');
    return dress(Target, 'status-goal', {
      kind: [GOAL_PHASE_LABEL[set.phase], goalPosition(set)].filter((x) => x !== null).join(' · '),
      clock: (now) => shortSpan((set.endedAt ?? now) - set.startedAt),
      detail: React.createElement(GoalRow, { chatId: row.chatId, set }),
      actions: [
        {
          id: 'clear',
          label: 'Clear goal',
          danger: true,
          onPress: () => void writeGoal(row.chatId, null),
        },
      ],
    });
  },
  tasks: ({ row }) =>
    dress(ListChecks, 'status-tasks', { detail: React.createElement(TasksDetail, { row }) }),
  reminder: ({ row }) => {
    const every = row.reminderEvery;
    return dress(Bell, 'status-reminder', {
      clock: every != null ? () => describeReminderEvery(every) : undefined,
      detail: React.createElement(TextDetail, {
        text: row.reminder ?? '',
        testID: 'reminder-full-text',
      }),
      actions: [
        {
          id: 'clear',
          label: 'Clear reminder',
          danger: true,
          onPress: () => void writeReminder(row.chatId, null),
        },
      ],
    });
  },
  /** A pending self-wake is a scheduled future turn, so it is never invisible. */
  wake: ({ row }) => {
    const wake = row.pendingWake ?? null;
    const pause = creditPause(row);
    return dress(AlarmClock, 'status-wake', {
      clock: wake
        ? (now) => {
            const note = pause === null ? '' : ` · paused · ${creditPauseText(pause, now)}`;
            return `${formatWakeCountdown(wake.fireAt - now)}${note}`;
          }
        : undefined,
      detail: wake ? React.createElement(WakeDetail, { chatId: row.chatId, wake }) : undefined,
      actions: [
        {
          id: 'cancel',
          label: wake?.every === undefined ? 'Cancel wake' : 'Stop loop',
          danger: true,
          onPress: () => void cancelWake(row.chatId),
        },
      ],
    });
  },
  parent: ({ row, navigate }) =>
    dress(MessageSquareShare, 'status-parent', {
      onPress: () => navigate(`/chats/${row.parentChatId}`),
    }),
  job: ({ row, navigate }) =>
    dress(Zap, 'status-job', { onPress: () => navigate(`/settings/job-editor?id=${row.jobId}`) }),
  /** Claude Code's own provider-level context; its default open state is the account's verbosity. */
  context: ({ providerContext, contextVerbosity }) => {
    const entries = Object.entries(providerContext ?? {}).sort(
      ([, a], [, b]) => a.firstSeq - b.firstSeq,
    );
    return dress(Info, 'status-context', {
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
    });
  },
  archived: ({ row }) =>
    dress(Archive, 'status-archived', {
      actions: [{ id: 'unarchive', label: 'Unarchive', onPress: () => toggleArchive(row) }],
    }),
  hidden: ({ row }) =>
    dress(EyeOff, 'status-hidden', {
      actions: [{ id: 'show', label: 'Show', onPress: () => setChatHidden(row.chatId, false) }],
    }),
  snoozed: ({ row }) =>
    dress(Clock, 'status-snoozed', {
      actions: [{ id: 'unsnooze', label: 'Unsnooze', onPress: () => unsnoozeChat(row.chatId) }],
    }),
};

/** The sheet's row for each entry. */
export function aboutItems(entries: StatusEntry[], ctx: AboutContext): StatusItem[] {
  return entries.map((e) => ({
    ...DRESS[e.kind](ctx),
    id: e.kind,
    tier: 'about' as const,
    summary: e.text,
    count: e.count,
    warn: e.warn,
  }));
}
