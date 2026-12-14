// Where a dragged chat, task or area would land, and the op that sends it
// (spec/15 § Tasks grouping → Moving things). Pure: it is given the measured
// rows of the list and the finger's place in the list's content, and answers
// with a target (what lights up / where the slot opens) plus the `TaskOp`, or
// null when dropping there would change nothing.

import type { TaskArea, TaskItem, TaskOp } from '@patch/wire';

export type DragSubject =
  | { kind: 'chat'; id: string }
  | { kind: 'task'; id: string }
  | { kind: 'area'; id: string };

/** One measured row of the list, in content coordinates (slot-free). */
export interface Zone {
  key: string;
  kind:
    | 'area'
    | 'task'
    | 'task-chat'
    | 'task-empty'
    | 'new-task'
    | 'new-area'
    | 'unsorted'
    | 'unsorted-chat';
  y: number;
  h: number;
  areaId?: string;
  taskId?: string;
}

export type DropTarget =
  | { kind: 'chat-into'; taskId: string | null }
  | { kind: 'task-place'; areaId: string; beforeId: string | null }
  | { kind: 'area-place'; beforeId: string | null };

export interface Resolved {
  target: DropTarget;
  op: TaskOp;
}

export interface DropData {
  areas: readonly TaskArea[];
  tasks: readonly TaskItem[];
}

/** The height the dashed slot takes in the list (46 + 8 below). */
export const SLOT_H = 54;

const TASK_KINDS = new Set<Zone['kind']>(['task', 'task-chat', 'task-empty']);

function nearest(zones: readonly Zone[], y: number): Zone | null {
  let best: Zone | null = null;
  let bestD = Infinity;
  for (const z of zones) {
    const d = y < z.y ? z.y - y : y > z.y + z.h ? y - (z.y + z.h) : 0;
    if (d < bestD) {
      best = z;
      bestD = d;
    }
  }
  return best;
}

/** Zones below the open slot sit one slot lower than they were measured. */
export function shiftZones(zones: readonly Zone[], slotY: number | null): Zone[] {
  if (slotY === null) return [...zones];
  return zones.map((z) => (z.y >= slotY ? { ...z, y: z.y + SLOT_H } : z));
}

/** Content y where the open slot starts for a target (null: it is not drawn). */
export function slotAnchor(target: DropTarget | null, zones: readonly Zone[]): number | null {
  if (target === null) return null;
  const bottom = (zs: Zone[]): number | null =>
    zs.length === 0 ? null : Math.max(...zs.map((z) => z.y + z.h));
  switch (target.kind) {
    case 'chat-into':
      return target.taskId === null
        ? bottom(zones.filter((z) => z.kind === 'unsorted' || z.kind === 'unsorted-chat'))
        : bottom(zones.filter((z) => z.taskId === target.taskId));
    case 'task-place': {
      const at = zones.find((z) =>
        target.beforeId === null
          ? z.kind === 'new-task' && z.areaId === target.areaId
          : z.kind === 'task' && z.taskId === target.beforeId,
      );
      return at?.y ?? null;
    }
    case 'area-place': {
      const at = zones.find((z) =>
        target.beforeId === null
          ? z.kind === 'new-area'
          : z.kind === 'area' && z.areaId === target.beforeId,
      );
      return at?.y ?? null;
    }
  }
}

/** The area a zone belongs to, if any. */
function areaOf(z: Zone, data: DropData): string | undefined {
  if (z.areaId !== undefined) return z.areaId;
  return z.taskId === undefined ? undefined : data.tasks.find((t) => t.id === z.taskId)?.areaId;
}

/** Midpoint of everything satisfying `in` (a task's or area's whole block). */
function midOf(zones: readonly Zone[], inBlock: (z: Zone) => boolean): number {
  const block = zones.filter(inBlock);
  const top = Math.min(...block.map((z) => z.y));
  const bottom = Math.max(...block.map((z) => z.y + z.h));
  return (top + bottom) / 2;
}

function resolveChat(chatId: string, z: Zone, data: DropData): Resolved | null {
  let taskId: string | null;
  if (TASK_KINDS.has(z.kind) && z.taskId !== undefined) taskId = z.taskId;
  else if (z.kind === 'unsorted' || z.kind === 'unsorted-chat') taskId = null;
  else return null;
  const current = data.tasks.find((t) => t.chatIds.includes(chatId))?.id ?? null;
  if (taskId === current) return null;
  return {
    target: { kind: 'chat-into', taskId },
    op: { kind: 'chat.assign', chatId, taskId },
  };
}

function resolveTask(
  id: string,
  y: number,
  z: Zone,
  zones: readonly Zone[],
  data: DropData,
): Resolved | null {
  const subject = data.tasks.find((t) => t.id === id);
  if (subject === undefined) return null;
  const inArea = (areaId: string): TaskItem[] => data.tasks.filter((t) => t.areaId === areaId);
  let areaId: string;
  let beforeId: string | null;
  if (z.kind === 'area' && z.areaId !== undefined) {
    // On a header: first in that area.
    areaId = z.areaId;
    beforeId = inArea(areaId).find((t) => t.id !== id)?.id ?? null;
  } else if (z.kind === 'new-task' && z.areaId !== undefined) {
    areaId = z.areaId;
    beforeId = null;
  } else if (TASK_KINDS.has(z.kind) && z.taskId !== undefined) {
    const over = data.tasks.find((t) => t.id === z.taskId);
    if (over === undefined) return null;
    areaId = over.areaId;
    const taskId = z.taskId;
    if (y < midOf(zones, (q) => q.taskId === taskId)) beforeId = over.id;
    else {
      const siblings = inArea(areaId);
      beforeId = siblings[siblings.indexOf(over) + 1]?.id ?? null;
    }
  } else return null;

  if (beforeId === id) return null;
  if (subject.areaId === areaId) {
    const siblings = inArea(areaId);
    const next = siblings[siblings.indexOf(subject) + 1]?.id ?? null;
    if (beforeId === next) return null;
  }
  return {
    target: { kind: 'task-place', areaId, beforeId },
    op: { kind: 'task.place', id, areaId, beforeId },
  };
}

function resolveArea(
  id: string,
  y: number,
  z: Zone,
  zones: readonly Zone[],
  data: DropData,
): Resolved | null {
  const index = data.areas.findIndex((a) => a.id === id);
  if (index < 0) return null;
  const overId = areaOf(z, data);
  let beforeId: string | null;
  if (overId !== undefined) {
    const overIndex = data.areas.findIndex((a) => a.id === overId);
    if (overIndex < 0) return null;
    beforeId =
      y < midOf(zones, (q) => areaOf(q, data) === overId)
        ? overId
        : (data.areas[overIndex + 1]?.id ?? null);
  } else if (z.kind === 'new-area' || z.kind === 'unsorted' || z.kind === 'unsorted-chat') {
    beforeId = null;
  } else return null;

  if (beforeId === id) return null;
  if (beforeId === (data.areas[index + 1]?.id ?? null)) return null;
  return { target: { kind: 'area-place', beforeId }, op: { kind: 'area.place', id, beforeId } };
}

/**
 * What dropping `subject` with the finger at content-y `y` would do. `zones`
 * are already shifted for the open slot. Null: nowhere to drop, or no change.
 */
export function resolveDrop(
  subject: DragSubject,
  y: number,
  zones: readonly Zone[],
  data: DropData,
): Resolved | null {
  const z = nearest(zones, y);
  if (z === null) return null;
  switch (subject.kind) {
    case 'chat':
      return resolveChat(subject.id, z, data);
    case 'task':
      return resolveTask(subject.id, y, z, zones, data);
    case 'area':
      return resolveArea(subject.id, y, z, zones, data);
  }
}

/**
 * Pixels to scroll this frame while the finger is within `edge` of the list's
 * top (negative) or bottom (positive); 0 elsewhere. Faster the nearer the edge.
 */
export function autoScrollStep(
  fingerY: number,
  top: number,
  bottom: number,
  edge = 64,
  max = 18,
): number {
  if (fingerY < top + edge) return -Math.round(max * Math.min(1, (top + edge - fingerY) / edge));
  if (fingerY > bottom - edge)
    return Math.round(max * Math.min(1, (fingerY - (bottom - edge)) / edge));
  return 0;
}
