import { useEffect, useMemo, useState } from 'react';
import {
  deriveArtifacts,
  describeChatStatus,
  liveItemOf,
  mergeArtifacts,
  type ArtifactRef,
  type LiveItem,
  type ServerArtifact,
  type StatusEntry,
} from '@patch/wire';
import type { ChatJobTick } from '@patch/wire/jobs';
import { loggedOf } from '@patch/wire/rows';
import { api } from '../api/rest.js';
import { useChatJobTicks } from '../lib/jobTicks.js';
import { useRunningItems } from '../lib/running.js';
import { useBrowserHandoffStore } from '../stores/browserHandoffStore.js';
import { useChatStore } from '../stores/chatStore.js';
import type { ChatRow } from '../stores/types.js';

/** What is live in the chat but not on the host's running list: the in-chat browser and job ticks. */
export function useOffListLive(chatId: string): { browsing: boolean; jobs: ChatJobTick[] } {
  const { jobs } = useChatJobTicks(chatId);
  const browsing = useBrowserHandoffStore((s) => Boolean(s.status[chatId] ?? s.handoffs[chatId]));
  return { browsing, jobs };
}

export interface ChatStatus {
  entries: StatusEntry[];
  artifacts: ArtifactRef[];
  archiveArtifact: (artifactId: string) => void;
}

/**
 * The chat's status list, drawn from the shared model. Artifacts come from the transcript plus the
 * server's list, since the transcript is paged; the list is fetched again when the chat publishes.
 */
export function useChatStatus(row: ChatRow): ChatStatus {
  const { chatId } = row;
  const timeline = useChatStore((s) => s.timelines[chatId]);
  const items = useRunningItems(chatId);
  const { browsing, jobs } = useOffListLive(chatId);
  const running = useMemo<LiveItem[]>(
    () => [
      ...items.map(liveItemOf),
      ...(browsing ? [{ id: 'browser', kind: 'browser' as const, label: 'In-chat browser' }] : []),
      ...jobs.map((j) => ({ id: j.jobId, kind: 'tick' as const, label: j.name })),
    ],
    [items, browsing, jobs],
  );
  const live = useMemo(() => deriveArtifacts(loggedOf(timeline ?? [])), [timeline]);
  const [served, setServed] = useState<ServerArtifact[]>([]);
  const [archivedIds, setArchivedIds] = useState<ReadonlySet<string>>(new Set());
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let cancelled = false;
    Promise.all([api.getChatArtifacts(chatId), api.getChatArtifacts(chatId, true)])
      .then(([shown, archived]) => {
        if (cancelled) return;
        setServed(shown.artifacts);
        setArchivedIds(new Set(archived.artifacts.map((a) => a.artifactId)));
      })
      .catch((err) => console.error('chat status: could not load the artifact list', err));
    return () => {
      cancelled = true;
    };
  }, [chatId, live.length, reload]);
  const artifacts = useMemo(
    () => mergeArtifacts(live, served, archivedIds),
    [live, served, archivedIds],
  );
  const entries = useMemo(
    () => describeChatStatus({ ...row, running, artifacts }, Date.now()),
    [row, running, artifacts],
  );
  const archiveArtifact = (artifactId: string): void => {
    api
      .archiveChatArtifacts(chatId, [artifactId])
      .then(() => setReload((n) => n + 1))
      .catch((err) => console.error('chat status: could not archive the artifact', err));
  };
  return { entries, artifacts, archiveArtifact };
}
