// Everything running in this chat, one item each: the host's list (agents, watches, processes),
// the agent's browser, its use of the host's screen and scheduled job ticks, all counted under one spinner.

import React from 'react';
import { useRouter } from 'expo-router';
import { Bot, CalendarClock, Globe, Monitor, Terminal } from 'lucide-react-native';
import {
  activeNote,
  errorCopy,
  formatRunElapsed,
  runningScreenCall,
  screenActionLabel,
  isLive,
  liveItemOf,
  type LiveItem,
  watchTailCommand,
  type RunningItem,
} from '@patch/wire';
import { api } from '../../../api/rest';
import { getWs } from '../../../api/ws';
import { useBrowserHandoffStore } from '../../../stores/browserHandoffStore';
import { useChatStore } from '../../../stores/chatStore';
import { useUiStore } from '../../../stores/uiStore';
import type { ChatRow } from '../../../stores/types';
import { useRunning, type AgentItem } from '../../../stores/running';
import {
  browsingSummary,
  canStopBrowser,
  driveState,
  siteOf,
  viewedTab,
} from '../../../lib/browserHandoff';
import { terminalRoute } from '../../../lib/hostFiles';
import {
  refreshJobTicks,
  soonestTick,
  tickCountdown,
  tickSchedule,
  useChatJobTicks,
} from '../../../lib/jobTicks';
import { BrowserLiveCard } from '../../browser/BrowserLiveCard';
import { DelegateTranscript } from '../../DelegateTranscript';
import { BackgroundTaskDetail } from './details/BackgroundTaskDetail';
import { errorItem } from './useAwareItems';
import type { StatusItem } from './types';

function outOfCreditNote(credit: NonNullable<AgentItem['outOfCredit']>): string {
  return credit.resetsAt === undefined
    ? 'out of credit'
    : `out of credit until ${new Date(credit.resetsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

function runningToStatusItem(
  chatId: string,
  item: RunningItem,
  row: ChatRow | undefined,
  router: ReturnType<typeof useRouter>,
): StatusItem {
  const ended = !isLive(item);
  const stop = (): void => getWs().safeSend({ type: 'chat.running_stop', chatId, itemId: item.id });
  const elapsed = (now: number): string =>
    ended
      ? `${item.status} · ${formatRunElapsed(item.startedAt, item.endedAt!)}`
      : formatRunElapsed(item.startedAt, now);
  const base = {
    tier: 'running' as const,
    icon: item.kind === 'agent' ? Bot : Terminal,
    summary: item.kind === 'process' ? item.command : item.label,
    ended,
    clock: elapsed,
    stop: item.canStop ? stop : undefined,
  };
  const stopAction = item.canStop
    ? [{ id: 'stop', label: 'Stop', danger: true, onPress: stop }]
    : [];
  switch (item.kind) {
    case 'agent': {
      const { lastActivityAt } = item;
      return {
        ...base,
        id: `agent:${item.id}`,
        kind: item.followUp ? 'agent · follow-up' : 'agent',
        kindNote:
          ended || item.outOfCredit || lastActivityAt === undefined
            ? undefined
            : (now) => activeNote(now - lastActivityAt),
        clock: item.outOfCredit && !ended ? () => outOfCreditNote(item.outOfCredit!) : elapsed,
        detail: React.createElement(DelegateTranscript, { chatId, delegateId: item.id }),
        actions: stopAction,
        testID: 'status-delegate',
      };
    }
    case 'watch':
      return {
        ...base,
        id: `task:${item.id}`,
        kind: 'command',
        detail: React.createElement(BackgroundTaskDetail, { chatId, task: item }),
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
                        watchTailCommand(item.outputFile),
                      ) as never,
                    ),
                },
              ]
            : []),
          ...stopAction,
        ],
        testID: 'status-task',
      };
    case 'process':
      return {
        ...base,
        id: `stray:${item.id}`,
        kind: 'command',
        mono: true,
        actions: stopAction,
        testID: 'status-stray',
      };
  }
}

/**
 * The agent's browser. While it needs the user the transcript's sign-in card speaks for it and there is no
 * row; otherwise a running row whose detail is the live card (BrowserLiveCard, also the sign-in form).
 */
function useBrowserItem(chatId: string): StatusItem | null {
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
  // The sign-in card in the transcript is the prompt while it needs the user; a status line would say it twice.
  if (state === 'needs') return null;
  const site = siteOf(status?.tabs.find((t) => t.tabId === tabId)?.url ?? frame?.url ?? '');
  const since = status?.since;
  return {
    id: 'browser',
    tier: 'running',
    icon: Globe,
    kind: 'browser',
    summary: browsingSummary(timeline ?? [], summaries) ?? status?.action ?? site ?? 'Browser',
    clock: since === undefined ? undefined : (now) => formatRunElapsed(since, now),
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

/**
 * The agent using the host's screen (spec/15 § Screen control): the action of its running
 * patch_screen_* call and how long it has run, with Stop. Derived from the chat's own timeline,
 * as the web's bar is.
 */
function useScreenItem(chatId: string): StatusItem | null {
  const timeline = useChatStore((s) => s.timelines[chatId]);
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId);
  // Only while the turn runs: an interrupted turn's call has no result, and one waiting on its
  // permission card is not acting yet.
  const turnRunning = useChatStore((s) => s.chats[chatId]?.chatStatus?.state === 'running');
  const call = timeline && turnRunning ? runningScreenCall(timeline) : undefined;
  if (!call || hostId === undefined) return null;
  const since = call.startedAt;
  const stop = async (): Promise<void> => {
    try {
      await api.stopComputerUse(hostId);
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.failed('stop'), { detail: e as Error });
    }
  };
  return {
    id: 'screen',
    tier: 'running',
    icon: Monitor,
    kind: 'screen',
    summary: screenActionLabel(call.tool ?? '', call.toolArgs),
    clock: since === undefined ? undefined : (now) => formatRunElapsed(since, now),
    stop,
    actions: [{ id: 'stop', label: 'Stop', danger: true, onPress: () => void stop() }],
    testID: 'status-screen',
  };
}

/** Jobs that re-prompt this chat on a schedule: next fire time, not a run in progress. */
function useJobTickItems(chatId: string): StatusItem[] {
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

/** `live` is everything running, the host's list and the rows only the phone knows, for the status model. */
export function useRunningItems(chatId: string): {
  running: StatusItem[];
  aware: StatusItem[];
  live: LiveItem[];
} {
  const router = useRouter();
  const row = useChatStore((s) => s.chats[chatId]);
  const { items, problems } = useRunning(chatId);
  const browser = useBrowserItem(chatId);
  const screen = useScreenItem(chatId);
  const ticks = useJobTickItems(chatId);
  const all = [
    ...problems.map((p, i) =>
      errorItem(
        i === 0 ? 'strays-error' : `strays-error-${i}`,
        `Can't list background processes: ${p.message}`,
      ),
    ),
    ...items.map((item) => runningToStatusItem(chatId, item, row, router)),
    ...(browser ? [browser] : []),
    ...(screen ? [screen] : []),
    ...ticks,
  ];
  return {
    running: all.filter((i) => i.tier === 'running'),
    aware: all.filter((i) => i.tier === 'aware'),
    live: [
      ...items.map(liveItemOf),
      ...(browser ? [{ id: browser.id, kind: 'browser' as const, label: browser.summary }] : []),
      ...(screen ? [{ id: screen.id, kind: 'screen' as const, label: screen.summary }] : []),
      ...ticks
        .filter((i) => i.tier === 'running')
        .map((i) => ({ id: i.id, kind: 'tick' as const, label: i.summary })),
    ],
  };
}
