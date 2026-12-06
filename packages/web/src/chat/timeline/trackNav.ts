import { type ChatBranch } from '@patch/wire';
import type { ChatEventEntry } from '../../stores/chatStore.js';

/** The track switcher shown on ONE forked turn: which of that fork point's tracks is active. */
export interface TrackNav {
  index: number;
  total: number;
  prevBranchId: string | null;
  nextBranchId: string | null;
}

/** Build the per-fork-point track navigation from a chat's branch graph. */
export function buildTrackNav(
  branches: ChatBranch[],
  activeBranchId: string,
): Map<number, TrackNav> {
  const byId = new Map(branches.map((b) => [b.branchId, b]));
  // The active branch and every ancestor of it — the path through the graph.
  const activePath: string[] = [];
  let cursor: string | null = activeBranchId;
  while (cursor !== null && !activePath.includes(cursor)) {
    activePath.push(cursor);
    cursor = byId.get(cursor)?.parentBranchId ?? null;
  }

  const bySeq = new Map<number, string[]>();
  for (const b of branches) {
    // A side thread is never a track to SWITCH to, so it gets its own marker, not a slot in the edit-fork `‹ n/m ›` switcher.
    if (b.forkFromSeq === null || b.parentBranchId === null || b.sideThread) continue;
    const tracks = bySeq.get(b.forkFromSeq) ?? [b.parentBranchId];
    tracks.push(b.branchId);
    bySeq.set(b.forkFromSeq, tracks);
  }

  const out = new Map<number, TrackNav>();
  for (const [seq, tracks] of bySeq) {
    // The parent track is an ancestor of every fork made here, so it matches the active path even when a FORK is the one being viewed.
    const activeId = activePath.find((id) => tracks.includes(id));
    const index = activeId === undefined ? -1 : tracks.indexOf(activeId);
    // A fork point on a track the user isn't currently on has no active member.
    if (index < 0) continue;
    out.set(seq, {
      index,
      total: tracks.length,
      prevBranchId: index > 0 ? (tracks[index - 1] ?? null) : null,
      nextBranchId: index < tracks.length - 1 ? (tracks[index + 1] ?? null) : null,
    });
  }
  return out;
}

/** An edit fork logs its replacement turn under a fresh seq. */
export function placeTrackNav(
  nav: Map<number, TrackNav>,
  branches: ChatBranch[],
  activeBranchId: string,
  timeline: readonly ChatEventEntry[],
): Map<number, TrackNav> {
  const byId = new Map(branches.map((b) => [b.branchId, b]));
  const forks: number[] = [];
  const seen = new Set<string>();
  let cursor = byId.get(activeBranchId);
  while (cursor && !seen.has(cursor.branchId)) {
    seen.add(cursor.branchId);
    if (cursor.forkFromSeq !== null && !cursor.sideThread) forks.unshift(cursor.forkFromSeq);
    cursor = cursor.parentBranchId === null ? undefined : byId.get(cursor.parentBranchId);
  }
  const out = new Map(nav);
  forks.forEach((from, i) => {
    const to = forks[i + 1] ?? Number.POSITIVE_INFINITY;
    const replacement = timeline.find(
      (e) => e.kind === 'message' && e.role === 'user' && e.seq >= from && e.seq < to,
    );
    const here = nav.get(from);
    if (replacement && here && !out.has(replacement.seq)) out.set(replacement.seq, here);
  });
  return out;
}
