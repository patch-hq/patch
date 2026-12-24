// A long-press drag in the Tasks grouping (spec/15 § Tasks grouping → Moving
// things): what is carried, where it would land, and whether a list edge is
// scrolling. Only what drawing needs lives here; the measuring and gesture are
// in components/chats/TaskDrag.tsx.

import { createAccountStore } from '@patch/client';
import type { TaskOp } from '@patch/wire';
import type { DragSubject, DropTarget } from '../lib/taskDrop';

export interface ActiveDrag {
  subject: DragSubject;
  /** What the lifted copy and the slot say. */
  label: string;
  target: DropTarget | null;
  /** What releasing here sends; null when it would change nothing. */
  op: TaskOp | null;
}

interface TaskDragState {
  drag: ActiveDrag | null;
  edge: 'top' | 'bottom' | null;
  /** A row is long-pressed and may become a drag: the list stops scrolling so the move reaches the drag. */
  armed: boolean;
  setArmed(armed: boolean): void;
  begin(subject: DragSubject, label: string): void;
  setTarget(target: DropTarget | null, op: TaskOp | null): void;
  setEdge(edge: 'top' | 'bottom' | null): void;
  end(): void;
}

const sameTarget = (a: DropTarget | null, b: DropTarget | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export const useTaskDragStore = createAccountStore<TaskDragState>((set, get) => ({
  drag: null,
  edge: null,
  armed: false,
  setArmed(armed) {
    if (get().armed !== armed) set({ armed });
  },
  begin(subject, label) {
    set({ drag: { subject, label, target: null, op: null }, edge: null });
  },
  setTarget(target, op) {
    const { drag } = get();
    if (drag === null || sameTarget(drag.target, target)) return;
    set({ drag: { ...drag, target, op } });
  },
  setEdge(edge) {
    if (get().edge !== edge) set({ edge });
  },
  end() {
    set({ drag: null, edge: null, armed: false });
  },
}));
