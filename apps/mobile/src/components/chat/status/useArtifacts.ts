// The chat's artifacts, newest first. The transcript is paged, so the server's list supplies the
// older ones and is refetched when a new one lands.

import { loggedOf } from '@patch/wire/rows';
import React from 'react';
import { useRouter, type Href } from 'expo-router';
import {
  deriveArtifacts,
  mergeArtifacts,
  type ArtifactRef,
  type ServerArtifact,
} from '@patch/wire';
import { apiUrl } from '../../../config';
import { api } from '../../../api/rest';
import { useChatStore } from '@patch/client';
import { artifactKey, openArtifactTarget } from '../../../lib/pads';
import { openArtifactViewer } from '../../ArtifactViewer';

export function useArtifacts(chatId: string): ArtifactRef[] {
  const timeline = useChatStore((s) => s.timelines[chatId]);
  const live = deriveArtifacts(loggedOf(timeline ?? []));
  const [served, setServed] = React.useState<ServerArtifact[]>([]);
  const [archivedIds, setArchivedIds] = React.useState<ReadonlySet<string>>(new Set());
  React.useEffect(() => {
    let cancelled = false;
    Promise.all([api.getChatArtifacts(chatId), api.getChatArtifacts(chatId, true)])
      .then(([shown, archived]) => {
        if (cancelled) return;
        setServed(shown.artifacts);
        setArchivedIds(new Set(archived.artifacts.map((a) => a.artifactId)));
      })
      .catch((err) => console.error('status: could not load the artifact list', err));
    return () => {
      cancelled = true;
    };
  }, [chatId, live.length]);
  return mergeArtifacts(live, served, archivedIds);
}

/** Opens an artifact exactly as its transcript card does. */
export function useOpenArtifact(): (a: ArtifactRef) => void {
  const router = useRouter();
  return (a) =>
    openArtifactTarget(
      a.url,
      a.title,
      { pushRoute: (r) => router.push(r as Href), viewer: openArtifactViewer },
      apiUrl,
      artifactKey(a.ref),
    );
}
