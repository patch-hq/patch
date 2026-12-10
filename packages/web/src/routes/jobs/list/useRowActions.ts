// What a row can do to its job. Every action reports its own failure; none
// has a fallback. The handlers are stable so memoised rows do not re-render.

import { createElement, useCallback, useMemo, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ArchiveRestore,
  Copy,
  ListOrdered,
  ListPlus,
  Pencil,
  Play,
  Trash2,
} from 'lucide-react';
import { errorCopy } from '@patch/wire';
import type { Job } from '@patch/wire/jobs';
import { api } from '../../../api/rest.js';
import type { ContextMenuItem } from '../../../components/ContextMenu.js';
import { openRef } from '../../../lib/open.js';
import { useLayoutStore } from '../../../stores/layoutStore.js';
import { useJobDraftStore, type JobDraftForm } from '../../../stores/jobDraftStore.js';
import { useUiStore } from '../../../stores/uiStore.js';
import { duplicateDraft, followsDraft, NEW_JOB_ID, type JobDraft } from '../model/draft.js';

const icon = (Icon: typeof Play): ReactNode =>
  createElement(Icon, { size: 14, 'aria-hidden': true });

/** The editor opens on a new job; the draft is what it starts from. */
export function openNewJob(draft: JobDraft): void {
  useJobDraftStore.getState().set(NEW_JOB_ID, draft as unknown as JobDraftForm);
  openRef({ kind: 'job', jobId: NEW_JOB_ID });
}

export interface RowActions {
  toggle(id: string, enabled: boolean): void;
  /** The menu for `job`; `inSequence` adds the way into its sequence. */
  menu(job: Job, inSequence: boolean): ContextMenuItem[];
}

export function useRowActions(): RowActions {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);

  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: ['jobs'] }), [qc]);
  const fail = useCallback(
    (verb: Parameters<typeof errorCopy.failed>[0]) =>
      (e: unknown): void =>
        pushError(errorCopy.failed(verb), { detail: (e as Error).message }),
    [pushError],
  );

  const toggle = useCallback(
    (id: string, enabled: boolean): void => {
      void (enabled ? api.enableJob(id) : api.disableJob(id)).then(refresh).catch(fail('update'));
    },
    [refresh, fail],
  );

  const menu = useCallback(
    (job: Job, inSequence: boolean): ContextMenuItem[] => {
      const archived = job.archived === true;
      const remove = async (): Promise<void> => {
        const ok = await useUiStore.getState().confirm({
          title: 'Delete job',
          message: `Delete “${job.name}”?`,
          confirmLabel: 'Delete',
          danger: true,
        });
        if (!ok) return;
        await api.deleteJob(job.id);
        useLayoutStore
          .getState()
          .closeWhere((r) =>
            r.kind === 'jobSequence'
              ? r.head === job.id
              : (r.kind === 'job' || r.kind === 'jobRuns' || r.kind === 'jobPrompt') &&
                r.jobId === job.id,
          );
        await refresh();
      };
      const items: ContextMenuItem[] = [
        {
          id: 'run',
          label: 'Run now',
          icon: icon(Play),
          run: () => {
            void api
              .runJob(job.id)
              .then(() => {
                openRef({ kind: 'jobRuns', jobId: job.id });
                return refresh();
              })
              .catch(fail('run'));
          },
        },
        {
          id: 'edit',
          label: 'Edit',
          icon: icon(Pencil),
          run: () => openRef({ kind: 'job', jobId: job.id }),
        },
      ];
      if (inSequence) {
        items.push({
          id: 'sequence',
          label: 'Edit sequence',
          icon: icon(ListOrdered),
          run: () => openRef({ kind: 'jobSequence', head: job.id }),
        });
      }
      items.push(
        {
          id: 'next',
          label: 'Add next step',
          icon: icon(ListPlus),
          run: () => openNewJob(followsDraft(job)),
        },
        {
          id: 'duplicate',
          label: 'Duplicate',
          icon: icon(Copy),
          run: () => openNewJob(duplicateDraft(job)),
        },
        {
          id: 'archive',
          label: archived ? 'Unarchive' : 'Archive',
          icon: icon(archived ? ArchiveRestore : Archive),
          run: () => {
            void api.patchJob(job.id, { archived: !archived }).then(refresh).catch(fail('archive'));
          },
        },
        {
          id: 'delete',
          label: 'Delete',
          icon: icon(Trash2),
          danger: true,
          run: () => void remove().catch(fail('delete')),
        },
      );
      return items;
    },
    [refresh, fail],
  );

  return useMemo(() => ({ toggle, menu }), [toggle, menu]);
}
