import type { ViewPage } from '@patch/wire';

export interface ViewPositionTarget {
  page: ViewPage;
  id?: string;
  seq?: number;
}

/** Quiet period after the last move before a position is reported. */
export const VIEW_POSITION_DEBOUNCE_MS = 800;

export function samePosition(a: ViewPositionTarget | null, b: ViewPositionTarget | null): boolean {
  return a !== null && b !== null && a.page === b.page && a.id === b.id && a.seq === b.seq;
}

/** The part of a remote position that says where it is, without who sent it or when. */
export function positionTarget(p: ViewPositionTarget): ViewPositionTarget {
  return {
    page: p.page,
    ...(p.id !== undefined ? { id: p.id } : {}),
    ...(p.seq !== undefined ? { seq: p.seq } : {}),
  };
}
