// What the user may want to know about this chat, each as one small icon: goal, tasks, Pads, reminder,
// wake, parent chat and job, provider context, and the archived / hidden / snoozed states.

import React from 'react';
import { useRouter, type Href } from 'expo-router';
import {
  AlarmClock,
  Archive,
  Bell,
  EyeOff,
  Info,
  LayoutTemplate,
  ListChecks,
  MessageSquareShare,
  Moon,
  Target,
  Zap,
} from 'lucide-react-native';
import { describeReminderEvery, formatWakeAt } from '@patch/wire';
import { apiUrl } from '../../../config';
import { api } from '../../../api/rest';
import { useChatStore } from '../../../stores/chatStore';
import { useSettingsStore } from '../../../stores/settingsStore';
import { useTaskDraftStore } from '../../../stores/taskDraftStore';
import { useUiStore } from '../../../stores/uiStore';
import { isHidden, isSnoozed, type ChatRow } from '../../../stores/types';
import { deriveArtifacts, mergeArtifacts, type ArtifactRow } from '../../../lib/artifacts';
import { cancelWake, todoSummary, writeGoal, writeReminder } from '../../../lib/chatMeta';
import { providerContextVerbosity } from '../../../lib/preferences';
import { openArtifactTarget } from '../../../lib/pads';
import {
  GOAL_PHASE_LABEL,
  creditPause,
  creditPauseText,
  goalPosition,
  goalTitle,
  shortSpan,
} from '@patch/wire';
import { formatWakeCountdown } from '../../../lib/snooze';
import { openArtifactViewer } from '../../ArtifactViewer';
import { showHiddenChat, toggleArchive, unsnoozeChat } from '../../ChatLongPressSheet';
import { ContextDisclosure } from '../../ContextDisclosure';
import { ArtifactsDetail } from './details/ArtifactsDetail';
import { GoalRow } from '../../goal/GoalRow';
import { TasksDetail } from './details/TasksDetail';
import { TextDetail } from './details/TextDetail';
import { WakeDetail } from './details/WakeDetail';
import type { StatusItem } from './types';

export function useGoalItem(row: ChatRow | undefined): StatusItem | null {
  const set = row?.goalSet;
  if (!row || !set) return null;
  const shown = set.goals[Math.min(set.current, set.goals.length - 1)]!;
  return {
    id: 'goal',
    tier: 'about',
    icon: Target,
    summary: goalTitle(shown),
    kind: [GOAL_PHASE_LABEL[set.phase], goalPosition(set)].filter((x) => x !== null).join(' · '),
    clock: (now) => shortSpan((set.endedAt ?? now) - set.startedAt),
    ...(set.phase === 'needs_you' || set.phase === 'paused' ? { warn: true } : {}),
    detail: React.createElement(GoalRow, { chatId: row.chatId, set }),
    actions: [
      {
        id: 'clear',
        label: 'Clear goal',
        danger: true,
        onPress: () => void writeGoal(row.chatId, null),
      },
    ],
    testID: 'status-goal',
  };
}

/** Also shown for an empty list while "Add tasks" has summoned it or a draft is queued. */
export function useTasksItem(row: ChatRow | undefined): StatusItem | null {
  const chatId = row?.chatId ?? '';
  const saved = useTaskDraftStore((s) => s.drafts[chatId]);
  const summoned = useUiStore((s) => s.taskAddChatId === chatId);
  if (!row) return null;
  const todos = row.todos;
  if (todos.length === 0 && !summoned && saved === undefined) return null;
  const { head, done } = todoSummary(todos);
  const queued = saved?.queued.length ?? 0;
  const text = todos.length === 0 ? 'Add tasks' : (head ?? 'All tasks done');
  return {
    id: 'tasks',
    tier: 'about',
    icon: ListChecks,
    count: todos.length > 0 ? `${done}/${todos.length}` : undefined,
    summary: queued > 0 ? `${text} · ${queued} queued` : text,
    detail: React.createElement(TasksDetail, { row }),
    testID: 'status-tasks',
  };
}

export function useReminderItem(row: ChatRow | undefined): StatusItem | null {
  const reminder = row?.reminder;
  if (!row || reminder == null || reminder.trim() === '') return null;
  const every = row.reminderEvery;
  return {
    id: 'reminder',
    tier: 'about',
    icon: Bell,
    summary: reminder,
    clock: every != null ? () => describeReminderEvery(every) : undefined,
    detail: React.createElement(TextDetail, { text: reminder, testID: 'reminder-full-text' }),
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
}

/** A pending self-wake is a scheduled future turn, so it is never invisible. */
export function useWakeItem(row: ChatRow | undefined): StatusItem | null {
  const wake = row?.pendingWake ?? null;
  if (!row || !wake) return null;
  const pause = creditPause(row);
  return {
    id: 'wake',
    tier: 'about',
    icon: AlarmClock,
    warn: pause !== null,
    summary: wake.message,
    clock: (now) => {
      const note = pause === null ? '' : ` · paused · ${creditPauseText(pause, now)}`;
      return `${formatWakeCountdown(wake.fireAt - now)}${note}`;
    },
    detail: React.createElement(WakeDetail, { chatId: row.chatId, wake }),
    actions: [
      {
        id: 'cancel',
        label: wake.every === undefined ? 'Cancel wake' : 'Stop loop',
        danger: true,
        onPress: () => void cancelWake(row.chatId),
      },
    ],
    testID: 'status-wake',
  };
}

/** The transcript is paged, so the server's list supplies older artifacts and is refetched on a new one. */
export function useArtifactsItem(chatId: string): StatusItem | null {
  const router = useRouter();
  const timeline = useChatStore((s) => s.timelines[chatId]);
  const live = deriveArtifacts(timeline ?? []);
  const [served, setServed] = React.useState<
    Awaited<ReturnType<typeof api.getChatArtifacts>>['artifacts']
  >([]);
  React.useEffect(() => {
    let cancelled = false;
    api
      .getChatArtifacts(chatId)
      .then((r) => {
        if (!cancelled) setServed(r.artifacts);
      })
      .catch((err) => console.error('status: could not load the artifact list', err));
    return () => {
      cancelled = true;
    };
  }, [chatId, live.length]);
  const artifacts = mergeArtifacts(live, served);
  if (artifacts.length === 0) return null;
  const open = (a: ArtifactRow): void =>
    openArtifactTarget(
      a.url,
      a.title,
      { pushRoute: (r) => router.push(r as Href), viewer: openArtifactViewer },
      apiUrl,
    );
  const newest = artifacts[0]!;
  const one = artifacts.length === 1;
  return {
    id: 'artifacts',
    tier: 'about',
    icon: LayoutTemplate,
    count: String(artifacts.length),
    summary: one ? newest.title : `${newest.title} +${artifacts.length - 1} more`,
    onPress: one ? () => open(newest) : undefined,
    detail: one ? undefined : React.createElement(ArtifactsDetail, { artifacts, onOpen: open }),
    testID: 'status-artifacts',
  };
}

export function useParentItem(row: ChatRow | undefined): StatusItem | null {
  const router = useRouter();
  const parentId = row?.parentChatId ?? null;
  const name = useChatStore((s) =>
    parentId === null ? null : (s.chats[parentId]?.name ?? row?.parentChatName ?? null),
  );
  if (parentId === null) return null;
  return {
    id: 'parent',
    tier: 'about',
    icon: MessageSquareShare,
    summary: name !== null ? `Started by "${name}" chat` : 'Started by another chat',
    onPress: () => router.push(`/chats/${parentId}`),
    testID: 'status-parent',
  };
}

/** The job that created this chat. */
export function useJobItem(row: ChatRow | undefined): StatusItem | null {
  const router = useRouter();
  const jobId = row?.jobId ?? null;
  const [label, setLabel] = React.useState('Loading job…');
  React.useEffect(() => {
    if (jobId === null) return;
    let live = true;
    setLabel('Loading job…');
    api
      .getJob(jobId)
      .then((job) => {
        if (live) setLabel(`Run by "${(job as { name: string }).name}" job`);
      })
      .catch((e: Error) => {
        if (live) setLabel(`Failed to load job: ${e.message}`);
      });
    return () => {
      live = false;
    };
  }, [jobId]);
  if (jobId === null) return null;
  return {
    id: 'job',
    tier: 'about',
    icon: Zap,
    summary: label,
    onPress: () => router.push(`/settings/job-editor?id=${jobId}` as `/settings/job-editor`),
    testID: 'status-job',
  };
}

/** Claude Code's own provider-level context this chat received; its default open state is the account's verbosity. */
export function useProviderContextItem(chatId: string): StatusItem | null {
  const held = useChatStore((s) => s.providerContext[chatId]);
  // A Settings load or edit since boot is newer than the boot-time read.
  const fromSettings = useSettingsStore((s) => s.data?.preferences.providerContextVerbosity);
  const verbosity = fromSettings ?? providerContextVerbosity();
  if (!held || verbosity === 'off') return null;
  const entries = Object.entries(held).sort(([, a], [, b]) => a.firstSeq - b.firstSeq);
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
          defaultOpen: verbosity === 'full',
        }),
      ),
    ),
    testID: 'status-context',
  };
}

/** Archived, hidden and snoozed chats still open normally; the chat names its own state. */
export function useStateItems(row: ChatRow | undefined): Array<StatusItem | null> {
  if (!row) return [null, null, null];
  return [
    row.status === 'archived'
      ? {
          id: 'archived',
          tier: 'about',
          icon: Archive,
          summary: 'Archived',
          actions: [{ id: 'unarchive', label: 'Unarchive', onPress: () => toggleArchive(row) }],
          testID: 'status-archived',
        }
      : null,
    // An archived chat that keeps the flag is drawn as archived only.
    isHidden(row)
      ? {
          id: 'hidden',
          tier: 'about',
          icon: EyeOff,
          summary: 'Hidden',
          actions: [{ id: 'show', label: 'Show', onPress: () => showHiddenChat(row.chatId) }],
          testID: 'status-hidden',
        }
      : null,
    // Derived from the clock, so a phone asleep through the wake time drops it on first paint.
    isSnoozed(row) && row.snoozedUntil !== null
      ? {
          id: 'snoozed',
          tier: 'about',
          icon: Moon,
          summary: `Snoozed until ${formatWakeAt(row.snoozedUntil)}`,
          actions: [{ id: 'unsnooze', label: 'Unsnooze', onPress: () => unsnoozeChat(row.chatId) }],
          testID: 'status-snoozed',
        }
      : null,
  ];
}

export function useAboutItems(chatId: string, row: ChatRow | undefined): Array<StatusItem | null> {
  return [
    useGoalItem(row),
    useTasksItem(row),
    useArtifactsItem(chatId),
    useReminderItem(row),
    useWakeItem(row),
    useParentItem(row),
    useJobItem(row),
    useProviderContextItem(chatId),
    ...useStateItems(row),
  ];
}
