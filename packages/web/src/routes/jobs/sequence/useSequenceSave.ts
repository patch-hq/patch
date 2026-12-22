// Stores a sequence's changes as one change in the head job's lane, so the order holds however long
// the link takes: re-pointed steps head outwards, then the removed ones.

import { useCallback, useState } from 'react';
import { errorCopy } from '@patch/wire';
import { draftFromJob, submitChange, toBody } from '@patch/client';
import { useLayoutStore } from '../../../stores/layoutStore.js';
import { useUiStore } from '../../../stores/uiStore.js';
import type { SavePlan } from './edit.js';

export function useSequenceSave(
  head: string,
  onDone: () => void,
): {
  saving: boolean;
  save(plan: SavePlan): Promise<void>;
} {
  const [saving, setSaving] = useState(false);

  const save = useCallback(
    async ({ patches, deletes }: SavePlan): Promise<void> => {
      const ui = useUiStore.getState();
      if (deletes.length > 0) {
        const ok = await ui.confirm({
          title: 'Delete steps',
          message: `Delete ${deletes.map((j) => `“${j.name}”`).join(', ')}?`,
          confirmLabel: 'Delete',
          danger: true,
        });
        if (!ok) return;
      }
      setSaving(true);
      try {
        await submitChange('job.sequence', {
          head,
          patches: patches.flatMap(({ job, trigger }) => {
            const write = toBody({ ...draftFromJob(job), trigger });
            return write.kind === 'patch' ? [{ id: write.id, body: write.body }] : [];
          }),
          deletes: deletes.map((j) => j.id),
        });
        for (const job of deletes) {
          useLayoutStore
            .getState()
            .closeWhere((r) =>
              r.kind === 'jobSequence'
                ? r.head === job.id
                : (r.kind === 'job' || r.kind === 'jobRuns' || r.kind === 'jobPrompt') &&
                  r.jobId === job.id,
            );
        }
      } catch (e) {
        ui.pushError(errorCopy.failed('save'), { detail: e as Error });
      } finally {
        setSaving(false);
        onDone();
      }
    },
    [head, onDone],
  );

  return { saving, save };
}
