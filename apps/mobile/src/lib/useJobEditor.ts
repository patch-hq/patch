// The job editor's state: one JobDraft, shared with web, over the loaded job.
// What the form does not show stays on the draft untouched, so a save never
// drops it.

import React from 'react';
import { Alert } from 'react-native';
import { JobWithCounts } from '@patch/wire/jobs';
import {
  blankDraft,
  defaultHostId,
  draftFromJob,
  isDirty,
  saveJob,
  usePresenceStore,
  usePreference,
  validateDraft,
  type JobDraft,
} from '@patch/client';
import { api } from '../api/rest';
import { buildRecentFolders } from './folderPicker';
import { useFolderStore } from '../stores/folderStore';
import { useRosterRows } from '../stores/rosterIndex';
import type { Job } from '@patch/wire/jobs';

export interface JobEditor {
  draft: JobDraft;
  update: (change: (d: JobDraft) => JobDraft) => void;
  loading: boolean;
  dirty: boolean;
  /** The host and folder a job placed nowhere starts on. */
  where: { hostId: string; folder: string };
  save: (jobs: readonly Job[]) => Promise<boolean>;
}

/** Fill the host and folder a new job has not been given; a message action has neither. */
function seeded(d: JobDraft, where: { hostId: string; folder: string }): JobDraft {
  if (d.action.type === 'message') return d;
  return {
    ...d,
    action: {
      ...d.action,
      hostId: d.action.hostId || where.hostId,
      folder: d.action.folder || where.folder,
    },
  };
}

export function useJobEditor(id: string | undefined): JobEditor {
  const isNew = !id || id === 'new';
  const zone = usePreference((p) => p.timezone ?? '');
  const [draft, setDraft] = React.useState(() => blankDraft(zone, null));
  const [fresh, setFresh] = React.useState(draft);
  const [loading, setLoading] = React.useState(!isNew);

  const chats = useRosterRows();
  const hostFolders = useFolderStore((s) => s.byHost);
  const hostId = usePresenceStore((s) => defaultHostId(s.hosts)) ?? '';
  const folder = React.useMemo(
    () => buildRecentFolders(chats, hostFolders).find((r) => r.hostId === hostId)?.folder ?? '',
    [chats, hostFolders, hostId],
  );
  const where = React.useMemo(() => ({ hostId, folder }), [hostId, folder]);

  React.useEffect(() => {
    if (isNew) return;
    let live = true;
    api
      .getJob(id)
      .then((raw) => {
        if (!live) return;
        const loaded = draftFromJob(JobWithCounts.parse(raw));
        setDraft(loaded);
        setFresh(loaded);
      })
      .catch((e: Error) => Alert.alert('Failed to load job', e.message))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [id, isNew]);

  // The host and folder arrive after the screen opens; they are not the user's edits.
  React.useEffect(() => {
    if (!isNew) return;
    setDraft((d) => seeded(d, where));
    setFresh((d) => seeded(d, where));
  }, [isNew, where]);

  const save = async (jobs: readonly Job[]): Promise<boolean> => {
    const first = Object.values(validateDraft(draft, jobs))[0];
    if (first) {
      Alert.alert('Check the form', first);
      return false;
    }
    try {
      await saveJob(api, draft);
      return true;
    } catch (e) {
      Alert.alert(isNew ? 'Create failed' : 'Save failed', (e as Error).message);
      return false;
    }
  };

  return { draft, update: setDraft, loading, dirty: isDirty(draft, fresh), where, save };
}
