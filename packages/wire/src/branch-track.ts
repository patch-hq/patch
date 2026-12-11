// Which entries make up one track (branch) of a chat (spec/04 § Branching).
// Shared by the host, which reads its own log this way, and the server, which
// answers every history request from its record this way.

/** The part of a branch a track is worked out from. */
export interface TrackBranch {
  branchId: string;
  parentBranchId: string | null;
  forkFromSeq: number | null;
  sideThread?: true;
}

export interface TrackSegment {
  branchId: string;
  /** Entries on this branch with seq <= this bound belong to the track. */
  upperBound: number;
}

/**
 * The chain of (branch, upper-seq-bound) segments a track is made of, root
 * last. The target branch's own segment has no bound (`Infinity`): every entry
 * it ever carries belongs to it.
 *
 * Each ancestor's bound is where its child forked from, but an edit fork and a
 * side thread disagree about whether the fork point itself belongs to the
 * parent's part: editing a message replaces it (the fork provides its own),
 * while a side thread hangs new content off a message both tracks show. So the
 * parent's bound is `forkFromSeq - 1` for an edit fork and `forkFromSeq` for a
 * side thread. A branch the graph does not name has an empty chain.
 */
export function branchChain(
  branches: readonly TrackBranch[],
  targetBranchId: string,
): TrackSegment[] {
  const byId = new Map(branches.map((b) => [b.branchId, b]));
  const chain: TrackSegment[] = [];
  let cur = byId.get(targetBranchId);
  let upperBound = Number.POSITIVE_INFINITY;
  const visited = new Set<string>();
  while (cur && !visited.has(cur.branchId)) {
    visited.add(cur.branchId);
    chain.push({ branchId: cur.branchId, upperBound });
    if (cur.parentBranchId === null) break;
    // A fork point can sit on a message this branch only inherited, so the
    // bound already in effect still caps every ancestor further up.
    upperBound = Math.min(
      upperBound,
      cur.forkFromSeq === null || cur.forkFromSeq === undefined
        ? Number.POSITIVE_INFINITY
        : cur.sideThread
          ? cur.forkFromSeq
          : cur.forkFromSeq - 1,
    );
    cur = byId.get(cur.parentBranchId);
  }
  return chain;
}

/** A test for "is the entry at `seq`, on `branchId`, part of this track". */
export function trackFilter(
  branches: readonly TrackBranch[],
  targetBranchId: string,
): (seq: number, branchId: string) => boolean {
  const bounds = new Map(
    branchChain(branches, targetBranchId).map((c) => [c.branchId, c.upperBound]),
  );
  return (seq, branchId) => {
    const bound = bounds.get(branchId);
    return bound !== undefined && seq <= bound;
  };
}

/** The track switcher shown on ONE forked turn: which of that fork point's tracks is active. */
export interface TrackNav {
  index: number;
  total: number;
  prevBranchId: string | null;
  nextBranchId: string | null;
}

/** Build the per-fork-point track navigation from a chat's branch graph. */
export function buildTrackNav(
  branches: readonly TrackBranch[],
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

/** An edit fork logs its replacement turn under a fresh seq: the switcher moves onto it. */
export function placeTrackNav(
  nav: Map<number, TrackNav>,
  branches: readonly TrackBranch[],
  activeBranchId: string,
  timeline: readonly { seq: number; kind: string; role?: string | undefined }[],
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

/** What switching track needs of a socket: the request, then a fresh replay of the chat. */
export interface TrackSwitchSocket {
  send(message: { type: 'chat.branch_switch_request'; chatId: string; branchId: string }): void;
  restartHistory(chatId: string): void;
}

/**
 * A different track is a different conversation: ask the host for it and drop
 * this one, so the host's replay of the new track repopulates it in order on
 * the socket. Throws if the socket does; the caller says so.
 */
export function switchTrack(ws: TrackSwitchSocket, chatId: string, branchId: string): void {
  ws.send({ type: 'chat.branch_switch_request', chatId, branchId });
  ws.restartHistory(chatId);
}
