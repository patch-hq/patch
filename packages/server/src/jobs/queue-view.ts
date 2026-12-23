// What a job has running and waiting, listed for `GET /api/jobs/:id/queue`. The
// waiting list stops at `QUEUE_VIEW_CAP`; `queuedTotal` says how many wait.

import type { JobQueueView } from './dispatch-types.js';
import { chatKey, type LiveFire } from './fire.js';
import type { FireStore } from './fire-store.js';

export const QUEUE_VIEW_CAP = 200;

export function queueView(store: FireStore, jobId: string): JobQueueView {
  const live = (ids: Array<[string, unknown]>): LiveFire[] =>
    ids.flatMap(([id]) => {
      const f = store.get(id);
      return f && f.state !== 'held' ? [f] : [];
    });
  const common = (f: LiveFire) => ({
    chatId: chatKey(f),
    trigger: f.trigger,
    actionType: f.delivery.kind === 'chat' ? f.delivery.actionType : ('script' as const),
    hostId: f.delivery.hostId,
    ...(f.delivery.folder !== undefined ? { folder: f.delivery.folder } : {}),
  });
  return {
    inFlight: live(store.slotsOfJob.take(jobId)).map((f) => ({
      ...common(f),
      localId: f.delivery.kind === 'chat' ? f.delivery.localId : f.id,
      startedAt: f.sentAt ?? f.createdAt,
    })),
    queued: live(store.queuedOfJob.take(jobId, QUEUE_VIEW_CAP)).map((f) => ({
      ...common(f),
      fireId: f.id,
      queuedAt: f.createdAt,
    })),
    queuedTotal: store.queuedOfJob.size(jobId),
  };
}
