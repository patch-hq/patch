// Everything the chat has to say about itself (spec/15 § Chat detail → Status): the wire describes
// the chat, the pure builders dress it, and this gathers the facts.

import { describeChatStatus } from '@patch/wire';
import { type ChatRow } from '@patch/client';
import { aboutEntries, aboutItems } from './aboutBuilders';
import { useArtifacts, useOpenArtifact } from './useArtifacts';
import { errorItem, useAwareItems } from './useAwareItems';
import { useAboutContext, useJobName } from './useAboutItems';
import { useRunningItems } from './useRunningItems';
import { sortAware, type ChatStatusModel, type StatusItem } from './types';

export function useChatStatus(
  chatId: string,
  row: ChatRow | undefined,
  onReviewPending: () => void,
): ChatStatusModel {
  const awareItems = useAwareItems(row, onReviewPending);
  const { running, aware: runningErrors, live } = useRunningItems(chatId);
  const artifacts = useArtifacts(chatId);
  const openArtifact = useOpenArtifact();
  const job = useJobName(row?.jobId ?? null);
  const ctx = useAboutContext(chatId, row, job.name);
  // Until the chat's row is loaded there is nothing to describe.
  const view =
    row &&
    describeChatStatus(
      {
        ...row,
        goalSet: row.goalSet ?? null,
        reminder: row.reminder ?? null,
        jobId: row.jobId ?? null,
        parentName: ctx?.parentName ?? row.parentChatName,
        jobName: job.name,
        running: live,
        artifacts,
      },
      Date.now(),
    );
  return {
    aware: sortAware([
      ...awareItems.filter((i): i is StatusItem => i !== null),
      ...runningErrors,
      ...(job.error ? [errorItem('job-error', `Failed to load job: ${job.error}`)] : []),
    ]),
    running,
    about: ctx && view ? aboutItems(aboutEntries(ctx, view), ctx) : [],
    artifacts,
    backgroundCount: view?.background.length ?? 0,
    agents: view?.agents ?? [],
    openArtifact,
  };
}
