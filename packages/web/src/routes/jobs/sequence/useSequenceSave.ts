// Writes a sequence's changes one job at a time. The first failure stops the
// save and is reported; whatever the server then holds is what the page shows,
// so a partly written sequence is never presented as saved.

import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { errorCopy } from '@patch/wire';
import { api } from '../../../api/rest.js';
import { useLayoutStore } from '../../../stores/layoutStore.js';
import { useUiStore } from '../../../stores/uiStore.js';
import { draftFromJob } from '../model/draft.js';
import { toBody } from '../model/toBody.js';
import type { SavePlan } from './edit.js';

export function useSequenceSave(onDone: () => void): {
  saving: boolean;
  save(plan: SavePlan): Promise<void>;
} {
  const qc = useQueryClient();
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
        for (const { job, trigger } of patches) {
          const write = toBody({ ...draftFromJob(job), trigger });
          if (write.kind === 'patch') await api.patchJob(write.id, write.body);
        }
        for (const job of deletes) {
          await api.deleteJob(job.id);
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
        ui.pushError(errorCopy.failed('save'), { detail: (e as Error).message });
      } finally {
        await qc.invalidateQueries({ queryKey: ['jobs'] });
        setSaving(false);
        onDone();
      }
    },
    [qc, onDone],
  );

  return { saving, save };
}
