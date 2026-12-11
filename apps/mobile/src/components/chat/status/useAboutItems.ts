import React from 'react';
import { useRouter, type Href } from 'expo-router';
import { api } from '../../../api/rest';
import { useChatStore } from '../../../stores/chatStore';
import { useSettingsStore } from '../../../stores/settingsStore';
import { useTaskDraftStore } from '../../../stores/taskDraftStore';
import { useUiStore } from '../../../stores/uiStore';
import type { ChatRow } from '../../../stores/types';
import { providerContextVerbosity } from '../../../lib/preferences';
import type { AboutContext } from './aboutBuilders';

/** The job's name once loaded; a failure is returned for the caller to show. */
export function useJobName(jobId: string | null): { name: string | null; error: string | null } {
  const [state, setState] = React.useState<{ name: string | null; error: string | null }>({
    name: null,
    error: null,
  });
  React.useEffect(() => {
    setState({ name: null, error: null });
    if (jobId === null) return;
    let live = true;
    api
      .getJob(jobId)
      .then((job) => live && setState({ name: (job as { name: string }).name, error: null }))
      .catch((e: Error) => live && setState({ name: null, error: e.message }));
    return () => {
      live = false;
    };
  }, [jobId]);
  return state;
}

/** Reads each store slice once and hands the pure builders everything they need. */
export function useAboutContext(
  chatId: string,
  row: ChatRow | undefined,
  jobName: string | null,
): AboutContext | null {
  const router = useRouter();
  const queuedTasks = useTaskDraftStore((s) => s.drafts[chatId]?.queued.length);
  const tasksSummoned = useUiStore((s) => s.taskAddChatId === chatId);
  const goalSummoned = useUiStore((s) => s.goalEditChatId === chatId);
  const providerContext = useChatStore((s) => s.providerContext[chatId]);
  const parentId = row?.parentChatId;
  const parentName = useChatStore((s) =>
    parentId === undefined ? undefined : s.chats[parentId]?.name,
  );
  // A Settings load or edit since boot is newer than the boot-time read.
  const fromSettings = useSettingsStore((s) => s.data?.preferences.providerContextVerbosity);
  if (!row) return null;
  return {
    row,
    queuedTasks,
    tasksSummoned,
    goalSummoned,
    parentName,
    jobName,
    providerContext,
    contextVerbosity: fromSettings ?? providerContextVerbosity(),
    navigate: (path) => router.push(path as Href),
  };
}
