// Everything that is running in this chat — delegate agents, background commands, stray processes,
// the agent's browser, scheduled job ticks — one item each, all counted under one spinner.

import React from 'react';
import { useRouter } from 'expo-router';
import { Bot, CalendarClock, Globe, Terminal } from 'lucide-react-native';
import { isHostAway, type StrayProcessRow, type WatchTaskRow } from '@patch/wire';
import { api } from '../../../api/rest';
import { getWs } from '../../../api/ws';
import { useBrowserHandoffStore } from '../../../stores/browserHandoffStore';
import { useChatStore, type DelegateUpdateInfo } from '../../../stores/chatStore';
import { useUiStore } from '../../../stores/uiStore';
import { formatElapsed, watchTailCommand } from '../../../lib/backgroundTasks';
import {
  browsingSummary,
  canStopBrowser,
  driveState,
  siteOf,
  viewedTab,
} from '../../../lib/browserHandoff';
import { terminalRoute } from '../../../lib/hostFiles';
import { isLiveDelegate } from '../../../lib/delegateStatus';
import {
  refreshJobTicks,
  soonestTick,
  tickCountdown,
  tickSchedule,
  useChatJobTicks,
} from '../../../lib/jobTicks';
import { useNow } from '../../CallParts';
import { BrowserLiveCard } from '../../browser/BrowserLiveCard';
import { DelegateTranscript } from '../../DelegateTranscript';
import { BackgroundTaskDetail } from './details/BackgroundTaskDetail';
import { errorItem } from './useAwareItems';
import type { StatusItem } from './types';

const NO_DELEGATES: Record<string, DelegateUpdateInfo> = {};
const WATCH_POLL_MS = 3_000;
const STRAY_POLL_MS = 5_000;

/** The chat's live delegate ids. The one place the worker count comes from. */
export function useLiveDelegates(chatId: string): Array<[string, DelegateUpdateInfo]> {
  const updates = useChatStore((s) => s.delegateUpdates[chatId] ?? NO_DELEGATES);
  const any = Object.keys(updates).length > 0;
  // A silent worker goes stale on the clock, not on an event.
  const now = useNow(any, 60_000);
  return Object.entries(updates).filter(([, d]) => isLiveDelegate(d, now));
}

export function useDelegateItems(chatId: string): StatusItem[] {
  const live = useLiveDelegates(chatId);
  return live.map(([id, d]) => {
    const credit = d.outOfCredit;
    const note = credit
      ? credit.resetsAt !== undefined
        ? `out of credit until ${new Date(credit.resetsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
        : 'out of credit'
      : null;
    return {
      id: `agent:${id}`,
      tier: 'running',
      icon: Bot,
      kind: d.followUp ? 'agent · follow-up' : 'agent',
      summary: d.label,
      kindNote:
        d.outOfCredit || d.lastActivityAt === undefined
          ? undefined
          : (now) =>
              now - d.lastActivityAt! < 10_000
                ? 'active now'
                : `active ${formatElapsed(d.lastActivityAt!, now)} ago`,
      clock: (now) => note ?? formatElapsed(d.since, now),
      detail: React.createElement(DelegateTranscript, { chatId, delegateId: id }),
      testID: 'status-delegate',
    };
  });
}

/** This chat's `patch_watch` tasks. Polled only while the host says one is running. */
export function useWatchTaskItems(chatId: string): StatusItem[] {
  const router = useRouter();
  const row = useChatStore((s) => s.chats[chatId]);
  const live = (row?.backgroundTasks ?? 0) > 0;
  const [tasks, setTasks] = React.useState<WatchTaskRow[]>([]);
  React.useEffect(() => {
    if (!live) {
      setTasks([]);
      return;
    }
    let alive = true;
    const load = async (): Promise<void> => {
      try {
        const res = await api.watchList(chatId);
        if (alive) setTasks(res.tasks);
      } catch {
        // A failed poll keeps the last rows: the live count, not this list, says whether any run.
      }
    };
    void load();
    const timer = setInterval(() => void load(), WATCH_POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [chatId, live]);

  const stop = async (task: WatchTaskRow): Promise<void> => {
    try {
      await api.watchStop(chatId, task.taskId);
    } catch (e) {
      useUiStore.getState().pushError(`stopping the task failed: ${(e as Error).message}`);
    }
  };

  if (!live) return [];
  return tasks.map((task) => {
    const running = task.status === 'running';
    return {
      id: `task:${task.taskId}`,
      tier: 'running',
      icon: Terminal,
      kind: 'command',
      summary: task.description,
      ended: !running,
      clock: running ? (now) => formatElapsed(task.startedAt, now) : () => task.status,
      stop: running ? () => stop(task) : undefined,
      detail: React.createElement(BackgroundTaskDetail, { chatId, task }),
      actions: [
        ...(row
          ? [
              {
                id: 'terminal',
                label: 'Terminal',
                onPress: () =>
                  router.push(
                    terminalRoute(
                      row.hostId,
                      row.folder === '' ? undefined : row.folder,
                      watchTailCommand(task.outputFile),
                    ) as never,
                  ),
              },
            ]
          : []),
        ...(running
          ? [{ id: 'stop', label: 'Stop', danger: true, onPress: () => void stop(task) }]
          : []),
      ],
      testID: 'status-task',
    };
  });
}

/** Processes this chat started outside Patch's tracked tools. Absent on a host that cannot list them (501). */
export function useStrayItems(chatId: string): StatusItem[] {
  const [rows, setRows] = React.useState<StrayProcessRow[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [unsupported, setUnsupported] = React.useState(false);
  // A host that is away already says so once; its timeouts add no second message.
  const hostAway = useChatStore((s) => isHostAway(s.chats[chatId]?.chatStatus));

  React.useEffect(() => {
    setUnsupported(false);
    setRows([]);
    let alive = true;
    const load = (): void => {
      void (async () => {
        try {
          const res = await api.strayProcesses(chatId);
          if (!alive) return;
          setRows(res.processes);
          setError(null);
        } catch (e) {
          if (!alive) return;
          if ((e as { status?: number }).status === 501) setUnsupported(true);
          else setError(e instanceof Error ? e.message : String(e));
        }
      })();
    };
    load();
    const poll = setInterval(load, STRAY_POLL_MS);
    return () => {
      alive = false;
      clearInterval(poll);
    };
  }, [chatId]);

  const stop = async (pid: number): Promise<void> => {
    try {
      const res = await api.strayProcessStop(chatId, pid);
      setRows(res.processes);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  if (unsupported) return [];
  const items: StatusItem[] = rows.map((r) => ({
    id: `stray:${r.pid}-${r.startedAt}`,
    tier: 'running',
    icon: Terminal,
    kind: 'command',
    summary: r.command,
    mono: true,
    ended: !r.running,
    clock: r.running
      ? (now) => formatElapsed(r.startedAt, now)
      : (now) => `ended after ${formatElapsed(r.startedAt, r.endedAt ?? now)}`,
    stop: r.running ? () => stop(r.pid) : undefined,
    actions: r.running
      ? [{ id: 'stop', label: 'Stop', danger: true, onPress: () => void stop(r.pid) }]
      : undefined,
    testID: 'status-stray',
  }));
  return error === null || hostAway
    ? items
    : [errorItem('strays-error', `Can't list background processes: ${error}`), ...items];
}

/**
 * The agent's browser. While it needs the user it is an aware line that opens the browser; otherwise
 * a running row whose detail is the live card (BrowserLiveCard, also the sign-in form).
 */
export function useBrowserItem(chatId: string): StatusItem | null {
  const handoff = useBrowserHandoffStore((s) => s.handoffs[chatId]);
  const frame = useBrowserHandoffStore((s) => s.frames[chatId]);
  const status = useBrowserHandoffStore((s) => s.status[chatId]);
  const view = useBrowserHandoffStore((s) => s.views[chatId]);
  const setView = useBrowserHandoffStore((s) => s.setView);
  const timeline = useChatStore((s) => s.timelines[chatId]);
  const summaries = useChatStore((s) => s.toolRunSummaries[chatId]);
  if (!status && !handoff) return null;

  const tabId = viewedTab(handoff, frame, status);
  const state = driveState(handoff, status, tabId);
  if (state === 'needs' && handoff) {
    return {
      id: 'browser-needs',
      tier: 'aware',
      tone: 'waiting',
      icon: Globe,
      summary: `Browser needs you · ${handoff.reason}`,
      actions: [{ id: 'open', label: 'Open', onPress: () => setView(chatId, 'open') }],
      onPress: () => setView(chatId, 'open'),
      testID: 'browser-status',
    };
  }
  const site = siteOf(status?.tabs.find((t) => t.tabId === tabId)?.url ?? frame?.url ?? '');
  const since = status?.since;
  return {
    id: 'browser',
    tier: 'running',
    icon: Globe,
    kind: 'browser',
    summary: browsingSummary(timeline ?? [], summaries) ?? status?.action ?? site ?? 'Browser',
    clock: since === undefined ? undefined : (now) => formatElapsed(since, now),
    expanded: view === 'card',
    onPress: () => setView(chatId, view === 'card' ? undefined : 'card'),
    detail: React.createElement(BrowserLiveCard, { chatId }),
    actions: canStopBrowser(status)
      ? [
          {
            id: 'stop',
            label: 'Stop',
            danger: true,
            onPress: () => getWs().safeSend({ type: 'patch.browser_view.stop', chatId }),
          },
        ]
      : undefined,
    testID: 'status-browser',
  };
}

/** Jobs that re-prompt this chat on a schedule: next fire time, not a run in progress. */
export function useJobTickItems(chatId: string): StatusItem[] {
  const { jobs, error } = useChatJobTicks(chatId);
  const fireAt = soonestTick(jobs)?.nextFireAt ?? null;
  // A moment after a fire, fetch again so a spent one is replaced.
  React.useEffect(() => {
    if (fireAt === null) return;
    const t = setTimeout(() => refreshJobTicks(chatId), Math.max(0, fireAt - Date.now()) + 1500);
    return () => clearTimeout(t);
  }, [chatId, fireAt]);

  if (error !== null) return [errorItem('jobs-error', `Failed to load scheduled jobs: ${error}`)];
  return jobs.map((job) => ({
    id: `job:${job.jobId}`,
    tier: 'running',
    icon: CalendarClock,
    kind: `job · ${tickSchedule(job)}`,
    summary: job.name,
    clock: (now) =>
      job.nextFireAt === null ? 'no next run' : `next ${tickCountdown(job.nextFireAt, now)}`,
    testID: 'status-job-tick',
  }));
}

export function useRunningItems(chatId: string): Array<StatusItem | null> {
  const browser = useBrowserItem(chatId);
  return [
    ...useDelegateItems(chatId),
    ...useWatchTaskItems(chatId),
    ...useStrayItems(chatId),
    browser,
    ...useJobTickItems(chatId),
  ];
}
