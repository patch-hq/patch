// Everything the chat has to say about itself (spec/15 § Chat detail → Status): the pure builders
// turn the chat's facts into entries and items; this gathers the facts.

import { LayoutTemplate } from 'lucide-react-native';
import { LIVE_ICON } from './liveIcons';
import { isLiveKind, overflowCount, type StatusEntry } from '@patch/wire';
import type { ChatRow } from '../../../stores/types';
import { aboutEntries, aboutItems } from './aboutBuilders';
import { useArtifacts, useOpenArtifact } from './useArtifacts';
import { errorItem, useAwareItems } from './useAwareItems';
import { useAboutContext, useJobName } from './useAboutItems';
import { useRunningItems } from './useRunningItems';
import { sortAware, type ChatStatusModel, type StatusChip, type StatusItem } from './types';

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
  const entries = ctx ? aboutEntries(ctx, artifacts, live, Date.now()) : [];
  const about = ctx ? aboutItems(entries, ctx) : [];
  const icons = new Map(about.map((i) => [i.id, i.icon]));
  const byId = new Map(artifacts.map((a) => [a.artifactId, a]));
  const chips: StatusChip[] = entries
    .filter((e) => e.chip)
    .map((e) => {
      const artifact = e.kind === 'artifact' ? byId.get(e.id) : undefined;
      const icon = artifact
        ? LayoutTemplate
        : isLiveKind(e.kind)
          ? LIVE_ICON[e.kind]
          : icons.get(e.id);
      return {
        id: e.id,
        kind: e.kind,
        label: e.text,
        count: e.count,
        warn: e.warn,
        ...(icon ? { icon } : {}),
        ...(artifact ? { onPress: () => openArtifact(artifact) } : {}),
      };
    });
  return {
    aware: sortAware([
      ...awareItems.filter((i): i is StatusItem => i !== null),
      ...runningErrors,
      ...(job.error ? [errorItem('job-error', `Failed to load job: ${job.error}`)] : []),
    ]),
    running,
    about,
    artifacts,
    chips,
    overflow: overflowCount(entries as StatusEntry[]),
    openArtifact,
  };
}
