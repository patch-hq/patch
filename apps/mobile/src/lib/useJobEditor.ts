// The job editor's state: one JobDraft, shared with web, over the loaded job.
// What the form does not show stays on the draft untouched, so a save never
// drops it.

import React from 'react';
import { JobListEntry, jobIdFromUuid } from '@patch/wire/jobs';
import {
  blankDraft,
  defaultHostId,
  draftFromJob,
  isDirty,
  submitChange,
  toBody,
  usePresenceStore,
  usePreference,
  validateDraft,
  type JobDraft,
  type LoadView,
} from '@patch/client';
import { randomUUID } from 'expo-crypto';
import { api } from '../api/rest';
import { useJobs } from './useJobs';
import { buildRecentFolders } from './folderPicker';
import { useFolderStore } from '../stores/folderStore';
import { useRosterRows } from '../stores/rosterIndex';
import type { Job } from '@patch/wire/jobs';
import { inform, reportFailure } from './dialogs';

export interface JobEditor {
  draft: JobDraft;
  update: (change: (d: JobDraft) => JobDraft) => void;
  loading: boolean;
  error: string | null;
  view: LoadView;
  retry(): Promise<void>;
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

  const { jobs, error, view, retry } = useJobs();
  const copied = jobs?.find((j) => j['id'] === id);
  React.useEffect(() => {
    if (isNew || copied === undefined || !loading) return;
    const loaded = draftFromJob(JobListEntry.parse(copied));
    setDraft(loaded);
    setFresh(loaded);
    setLoading(false);
  }, [isNew, copied, loading]);

  // The host and folder arrive after the screen opens; they are not the user's edits.
  React.useEffect(() => {
    if (!isNew) return;
    setDraft((d) => seeded(d, where));
    setFresh((d) => seeded(d, where));
  }, [isNew, where]);

  const save = async (jobs: readonly Job[]): Promise<boolean> => {
    const first = Object.values(validateDraft(draft, jobs))[0];
    if (first) {
      inform('Check the form', first);
      return false;
    }
    try {
      const out = toBody(draft);
      if (out.address) await api.patchAddress(out.address.id, out.address.body);
      await (out.kind === 'create'
        ? submitChange('job.create', { id: jobIdFromUuid(randomUUID()), body: out.body })
        : submitChange('job.patch', { id: out.id, body: out.body }));
      return true;
    } catch (e) {
      reportFailure(isNew ? 'create' : 'save', e);
      return false;
    }
  };

  return {
    draft,
    update: setDraft,
    loading,
    error,
    view,
    retry,
    dirty: isDirty(draft, fresh),
    where,
    save,
  };
}
