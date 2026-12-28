// The job editor's state: one JobDraft, shared with web, over the loaded job.
// What the form does not show stays on the draft untouched, so a save never
// drops it.

import React from 'react';
import { JobListEntry, jobIdFromUuid } from '@patch/wire/jobs';
import {
  ApiError,
  blankDraft,
  defaultHostId,
  draftFromJob,
  isDirty,
  submitChange,
  toBody,
  usePresenceStore,
  usePreference,
  validateDraft,
  type FormContext,
  type JobDraft,
  type LoadView,
  type Problems,
} from '@patch/client';
import { randomUUID } from 'expo-crypto';
import { api } from '../api/rest';
import { useJobs } from './useJobs';
import { buildRecentFolders } from './folderPicker';
import { useFolderStore } from '../stores/folderStore';
import { useRosterRows } from '../stores/rosterIndex';
import type { Job, WebhookLast } from '@patch/wire/jobs';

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
  /** What the form knows of the world: the account's zone, and where a new check goes. */
  ctx: FormContext;
  /** What is wrong with the form, once a save has been tried; each names its own field. */
  problems: Problems;
  /** Called by Test check: names a missing check or folder on its field, or says the check can be tested. */
  tryCheck: () => 'gate' | 'folder' | null;
  /** Why the last save was refused, in the server's words; null when it was not. */
  saveError: string | null;
  /** The last request the job's address received, for a webhook job that has one. */
  last: WebhookLast | undefined;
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
  const ctx = React.useMemo<FormContext>(() => ({ zone, where }), [zone, where]);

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

  const [last, setLast] = React.useState<WebhookLast | undefined>(undefined);
  const savedId = draft.base?.id;
  const webhook = draft.trigger.type === 'webhook';
  React.useEffect(() => {
    if (!webhook || savedId === undefined) {
      setLast(undefined);
      return undefined;
    }
    let live = true;
    api
      .jobWebhooks(savedId)
      .then((r) => live && setLast(r.last))
      // A job that has had no request has no sample to offer; the list says so.
      .catch(() => live && setLast(undefined));
    return () => {
      live = false;
    };
  }, [webhook, savedId]);

  const [attempted, setAttempted] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  // Testing the check before it can run names what it lacks on its own field, and only those fields.
  const [checkTried, setCheckTried] = React.useState(false);
  const problems = React.useMemo<Problems>(() => {
    if (!attempted && !checkTried) return {};
    const all = validateDraft(draft, (jobs as Job[] | undefined) ?? [], {
      ...ctx,
      ...(last ? { last } : {}),
    });
    if (attempted) return all;
    return {
      ...(all.gate !== undefined ? { gate: all.gate } : {}),
      ...(all.folder !== undefined ? { folder: all.folder } : {}),
    };
  }, [attempted, checkTried, draft, jobs, ctx, last]);

  /** The field the check lacks something on, or null when it can be tested. */
  const tryCheck = (): 'gate' | 'folder' | null => {
    setCheckTried(true);
    const all = validateDraft(draft, (jobs as Job[] | undefined) ?? [], {
      ...ctx,
      ...(last ? { last } : {}),
    });
    return all.gate !== undefined ? 'gate' : all.folder !== undefined ? 'folder' : null;
  };

  const save = async (all: readonly Job[]): Promise<boolean> => {
    setAttempted(true);
    setSaveError(null);
    if (Object.keys(validateDraft(draft, all, { ...ctx, ...(last ? { last } : {}) })).length > 0) {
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
      // The server's own sentence when it sent one, never a bare title.
      const detail = e instanceof ApiError ? e.detail : null;
      setSaveError(detail ?? (e instanceof Error ? e.message : String(e)));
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
    ctx,
    problems,
    tryCheck,
    saveError,
    last,
    save,
  };
}
