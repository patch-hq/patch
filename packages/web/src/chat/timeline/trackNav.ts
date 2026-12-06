import { type ChatBranch } from '@patch/wire';
import type { ChatEventEntry } from '../../stores/chatStore.js';

/**
 * spec/04 § Branching — the track switcher shown on ONE forked turn: which of
 * that fork point's tracks is active, how many there are, and the branch on
 * either side. `null` for an end of the range (the arrow is disabled).
 */
export interface TrackNav {
  index: number;
  total: number;
  prevBranchId: string | null;
  nextBranchId: string | null;
}

/**
 * Build the per-fork-point track navigation from a chat's branch graph.
 *
 * A fork point is a seq at which one or more branches were forked; its tracks
 * are the branch they forked FROM followed by the forks themselves, in creation
 * order. The active one is whichever track the active branch is on — the active
 * branch itself, or (for a fork of a fork) the ancestor of it that sits in this
 * fork point's track list.
 *
 * Returns a Map keyed by seq so the transcript can hand each entry a stable
 * object and keep its memoisation (spec/14 § Transcript render cost).
 */
export function buildTrackNav(
  branches: ChatBranch[],
  activeBranchId: string,
): Map<number, TrackNav> {
  const byId = new Map(branches.map((b) => [b.branchId, b]));
  // The active branch and every ancestor of it — the path through the graph.
  // Deepest-first: the active branch, then its parent, then its grandparent…
  const activePath: string[] = [];
  let cursor: string | null = activeBranchId;
  while (cursor !== null && !activePath.includes(cursor)) {
    activePath.push(cursor);
    cursor = byId.get(cursor)?.parentBranchId ?? null;
  }

  const bySeq = new Map<number, string[]>();
  for (const b of branches) {
    // spec/14 § Side threads panel — a side thread is never a track to
    // SWITCH to (it never becomes active, spec/04 § Branching), so it gets
    // its own marker (§ Side threads panel — "IN THE MAIN CHAT"), not a slot
    // in the edit-fork `‹ n/m ›` switcher.
    if (b.forkFromSeq === null || b.parentBranchId === null || b.sideThread) continue;
    const tracks = bySeq.get(b.forkFromSeq) ?? [b.parentBranchId];
    tracks.push(b.branchId);
    bySeq.set(b.forkFromSeq, tracks);
  }

  const out = new Map<number, TrackNav>();
  for (const [seq, tracks] of bySeq) {
    // The parent track is an ancestor of every fork made here, so it matches the
    // active path even when a FORK is the one being viewed. Resolve deepest-first
    // so the active track is the specific one on screen, not its ancestor.
    const activeId = activePath.find((id) => tracks.includes(id));
    const index = activeId === undefined ? -1 : tracks.indexOf(activeId);
    // A fork point on a track the user isn't currently on has no active member;
    // it isn't rendered (its turn isn't in this transcript either).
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

/**
 * An edit fork logs its replacement turn under a fresh seq, so the turn on
 * screen is not at the fork point's own seq (that one belongs to the track it
 * replaced). Move each fork point's switcher onto the replacement it produced:
 * walking the active path from the root, the replacement of the fork made at
 * `S` is the first user turn in `[S, S')`, where `S'` is the next fork down the
 * path (the deeper fork's cut-off). A replacement a deeper fork has itself
 * replaced is not on screen, so it gets no switcher.
 */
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
