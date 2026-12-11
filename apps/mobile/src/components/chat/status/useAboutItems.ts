import React from 'react';
import { useRouter, type Href } from 'expo-router';
import { apiUrl } from '../../../config';
import { api } from '../../../api/rest';
import { useChatStore } from '../../../stores/chatStore';
import { useSettingsStore } from '../../../stores/settingsStore';
import { useTaskDraftStore } from '../../../stores/taskDraftStore';
import { useUiStore } from '../../../stores/uiStore';
import type { ChatRow } from '../../../stores/types';
import { deriveArtifacts, mergeArtifacts } from '../../../lib/artifacts';
import { providerContextVerbosity } from '../../../lib/preferences';
import { openArtifactTarget } from '../../../lib/pads';
import { openArtifactViewer } from '../../ArtifactViewer';
import { buildAboutItems, type AboutContext } from './aboutBuilders';
import type { StatusItem } from './types';

/** The transcript is paged, so the server's list supplies older artifacts and is refetched on a new one. */
type Served = Awaited<ReturnType<typeof api.getChatArtifacts>>['artifacts'];

function useServedArtifacts(chatId: string, liveCount: number): Served {
  const [served, setServed] = React.useState<Served>([]);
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
  }, [chatId, liveCount]);
  return served;
}

function useJobLabel(jobId: string | null): string {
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
  return label;
}

/** Reads each store slice once and hands the pure builders everything they need. */
export function useAboutItems(chatId: string, row: ChatRow | undefined): Array<StatusItem | null> {
  const router = useRouter();
  const draft = useTaskDraftStore((s) => s.drafts[chatId]);
  const tasksSummoned = useUiStore((s) => s.taskAddChatId === chatId);
  const goalSummoned = useUiStore((s) => s.goalEditChatId === chatId);
  const timeline = useChatStore((s) => s.timelines[chatId]);
  const providerContext = useChatStore((s) => s.providerContext[chatId]);
  const parentId = row?.parentChatId ?? null;
  const parentName = useChatStore((s) =>
    parentId === null ? null : (s.chats[parentId]?.name ?? row?.parentChatName ?? null),
  );
  const fromSettings = useSettingsStore((s) => s.data?.preferences.providerContextVerbosity);
  const live = deriveArtifacts(timeline ?? []);
  const served = useServedArtifacts(chatId, live.length);
  const jobLabel = useJobLabel(row?.jobId ?? null);
  if (!row) return [];
  const ctx: AboutContext = {
    row,
    queuedTasks: draft?.queued.length ?? 0,
    hasTaskDraft: draft !== undefined,
    tasksSummoned,
    goalSummoned,
    artifacts: mergeArtifacts(live, served),
    openArtifact: (a) =>
      openArtifactTarget(
        a.url,
        a.title,
        { pushRoute: (r) => router.push(r as Href), viewer: openArtifactViewer },
        apiUrl,
      ),
    parentName,
    jobLabel,
    providerContext,
    contextVerbosity: fromSettings ?? providerContextVerbosity(),
    navigate: (path) => router.push(path as Href),
  };
  return buildAboutItems(ctx);
}
