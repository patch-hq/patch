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
  describeChatStatus,
  describeReminderEvery,
  ABOUT_KINDS,
  GOAL_PHASE_LABEL,
  goalPosition,
  LIVE_KINDS,
  liveKindCount,
  shortSpan,
  type AboutKind,
  type ArtifactRef,
  type ChatStatusView,
  type LiveItem,
  type LiveKind,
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

type Kind = 'goal' | LiveKind | 'artifact' | AboutKind | 'context';
export interface AboutEntry {
  id: string;
  kind: Kind;
  text: string;
  /** Beside the text: the goal's position, or tasks done of all. */
  count?: string;
  warn?: boolean;
  /** False for an artifact past the limit; it is only listed in the sheet. */
  chip: boolean;
}

/** Artifact chips drawn before the rest are summed up as "+N". */
export const ARTIFACT_CHIP_LIMIT = 5;

/** The sheet's sections, in order; the phone's own context row follows the job. */
export const STATUS_ORDER: readonly Kind[] = [
  ...LIVE_KINDS,
  'goal',
  'tasks',
  'artifact',
  ...ABOUT_KINDS.filter((k) => k !== 'tasks').flatMap((k) =>
    k === 'job' ? [k, 'context' as const] : [k],
  ),
];

/**
 * The strip is one row of small chips, so each kind of live thing is one chip counting its items;
 * the sheet lists them.
 */
function wireEntries(view: ChatStatusView): AboutEntry[] {
  const liveCounts = LIVE_KINDS.flatMap((kind): AboutEntry[] => {
    const n =
      kind === 'agent' ? view.agents.length : view.background.filter((b) => b.kind === kind).length;
    return n === 0 ? [] : [{ id: kind, kind, text: liveKindCount(kind, n), chip: true }];
  });
  return [
    ...liveCounts,
    ...(view.goal ? [{ id: 'goal', kind: 'goal' as const, chip: true, ...view.goal }] : []),
    ...view.items.map((a, n) => ({
      id: a.artifactId,
      kind: 'artifact' as const,
      text: a.title,
      chip: n < ARTIFACT_CHIP_LIMIT,
    })),
    ...view.about.map(({ kind, ...rest }) => ({ id: kind, kind, chip: true, ...rest })),
  ];
}

const own = (kind: Kind, text: string, count?: string): AboutEntry => ({
  id: kind,
  kind,
  text,
  chip: true,
  ...(count !== undefined ? { count } : {}),
});

/** The wire's entries plus the phone's own, in one order. */
export function aboutEntries(
  ctx: AboutContext,
  artifacts: ArtifactRef[],
  running: LiveItem[],
  now: number,
): AboutEntry[] {
  const { row, queuedTasks, tasksSummoned, providerContext, contextVerbosity } = ctx;
  const wire = wireEntries(
    describeChatStatus(
      {
        ...row,
        goalSet: row.goalSet ?? null,
        reminder: row.reminder ?? null,
        jobId: row.jobId ?? null,
        parentName: ctx.parentName ?? row.parentChatName,
        jobName: ctx.jobName,
        running,
        artifacts,
      },
      now,
    ),
  );
  const has = (kind: Kind): boolean => wire.some((e) => e.kind === kind);
  const queued = queuedTasks ? ` · ${queuedTasks} queued` : '';
  const entries: AboutEntry[] = wire.map((e) =>
    e.kind === 'tasks' ? { ...e, text: e.text + queued } : e,
  );
  if (!has('tasks') && (tasksSummoned || queuedTasks !== undefined)) {
    entries.push(own('tasks', `Add tasks${queued}`));
  }
  if (providerContext && contextVerbosity !== 'off') {
    entries.push(own('context', 'Provider context', String(Object.keys(providerContext).length)));
  }
  return entries.sort((a, b) => STATUS_ORDER.indexOf(a.kind) - STATUS_ORDER.indexOf(b.kind));
}

type Dress = Pick<StatusItem, 'icon'> &
  Partial<Pick<StatusItem, 'detail' | 'actions' | 'onPress' | 'clock' | 'kind' | 'testID'>>;

const dress = (icon: LucideIcon, testID: string, rest: Partial<Dress> = {}): Dress => ({
  icon,
  testID,
  ...rest,
});

/** Keyed by the entry id each dresses. */
const DRESS: Record<string, (ctx: AboutContext) => Dress> = {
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

/** The entries that open a row in the sheet; running and artifacts have their own sections. */
export function aboutItems(entries: AboutEntry[], ctx: AboutContext): StatusItem[] {
  return entries.flatMap((e) => {
    const build = DRESS[e.id];
    if (!build) return [];
    return [
      {
        ...build(ctx),
        id: e.id,
        tier: 'about' as const,
        summary: e.text,
        count: e.count,
        warn: e.warn,
      },
    ];
  });
}
