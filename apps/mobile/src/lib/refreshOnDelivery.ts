// A device copy is the server's last answer, so a change the server has just taken makes it stale. The change
// is laid into the copy the moment it is delivered, so nothing on screen steps back while the copy is asked
// again for what only the server knows.

import { jobsCopy, outbox, padCopy, padsCopy } from '@patch/client';
import type { ChangeEntry } from '@patch/outbox';
import { withChanges } from './useJobs';

const held = new Map<string, ChangeEntry>();
const keyOf = (lane: string, localId: string): string => `${lane}\0${localId}`;

function delivered(entry: ChangeEntry): void {
  if (entry.name.startsWith('job.')) {
    const copy = jobsCopy();
    const value = copy.use.getState().value;
    if (value) copy.set({ ...value, jobs: withChanges(value.jobs as never, [entry]) });
    void copy.refresh();
  } else if (entry.name === 'pad.patch') {
    const copy = padCopy(entry.lane);
    const value = copy.use.getState().value;
    const { name } = entry.body as { name?: string };
    if (value && name !== undefined) copy.set({ ...value, name });
    void copy.refresh();
    void padsCopy().refresh();
  } else if (entry.name.startsWith('view.')) {
    void padCopy(entry.lane).refresh();
    void padsCopy().refresh();
  }
}

outbox.subscribe((change) => {
  if (change.type === 'upsert') {
    if (change.entry.kind === 'change') {
      held.set(keyOf(change.entry.lane, change.entry.localId), change.entry);
    }
    return;
  }
  if (change.type !== 'remove') return;
  const key = keyOf(change.lane, change.localId);
  const entry = held.get(key);
  held.delete(key);
  if (change.delivered && entry !== undefined) delivered(entry);
});
