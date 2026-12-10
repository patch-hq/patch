// Handover between surfaces (spec/05 § Handover): the pure mapping between
// what a tab shows and the surface-neutral page/position the wire carries.

import type { ViewPage } from '@patch/wire';
import type { Ref } from '../model/types.js';

export interface ViewPositionTarget {
  page: ViewPage;
  id?: string;
  seq?: number;
}

/** The position a ref stands for; null for pages with no cross-surface equivalent. */
export function positionFromRef(ref: Ref, scrollSeq: number | null): ViewPositionTarget | null {
  switch (ref.kind) {
    case 'chat':
      return { page: 'chat', id: ref.chatId, ...(scrollSeq !== null ? { seq: scrollSeq } : {}) };
    case 'jobs':
      return { page: 'jobs' };
    case 'job':
      return { page: 'job', id: ref.jobId };
    case 'pads':
      return { page: 'pads' };
    case 'pad':
      return { page: 'pad', id: ref.padId };
    case 'settings':
      return { page: 'settings' };
    default:
      return null;
  }
}

/** What opens a position. */
export function refFromPosition(pos: ViewPositionTarget): Ref {
  const id = pos.id ?? '';
  switch (pos.page) {
    case 'chat':
      return { kind: 'chat', chatId: id };
    case 'jobs':
      return { kind: 'jobs' };
    case 'job':
      return { kind: 'job', jobId: id };
    case 'pads':
      return { kind: 'pads' };
    case 'pad':
      return { kind: 'pad', padId: id };
    case 'settings':
      return { kind: 'settings' };
  }
}
