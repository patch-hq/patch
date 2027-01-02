// A round of work in an item's chat: from when the chat sets to work until it is at rest. Each is an A2A task
// (spec/01 § Reading chats over A2A), so one that has ended never changes, and more work is a new round.

import type { AppItemState, AppPost, ChatSummary } from '@patch/wire';
import type { RecordedWork } from '../record-store.js';
import type { StoredItem } from './store.js';

/** A2A's task states, without their `TASK_STATE_` prefix. */
export type RoundState =
  | 'WORKING'
  | 'INPUT_REQUIRED'
  | 'AUTH_REQUIRED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELED';
export type RoundEnd = 'finished' | 'stopped' | 'canceled' | 'failed';

export interface Round {
  state: RoundState;
  /** How it ended; null while it has not. */
  ended: RoundEnd | null;
  /** The post that is its result. Kept here, since an item keeps only its latest posts. */
  result: AppPost | null;
  /** Why it failed or is held up, in the provider's or computer's words. */
  reason: string | null;
  /** Its chat's computer is away, so what it does now is not known. */
  offline: boolean;
  /** Where the round before ended: its last turn, seq and time. What is later belongs to this one. */
  afterTurn: string | null;
  afterSeq: number;
  afterAt: number;
  /** Where this one ended: the chat's last turn, and how far its record reached. */
  lastTurn: string | null;
  through: number | null;
  /** The seq of the last message the agent wrote in it. */
  said: number | null;
}

export interface Seen {
  item: StoredItem;
  row: ChatSummary | undefined;
  /** The item's state as the app API gives it. */
  state: AppItemState;
  work: RecordedWork;
}

/** States that say only that the computer is away, and nothing of the chat. */
const AWAY: ReadonlySet<string> = new Set(['host_offline', 'host_restarting']);

const isGone = (row: ChatSummary | undefined): boolean =>
  row === undefined || row.status === 'archived' || row.status === 'deleted';

/** The turn the host says ended last is not in the record yet, or has not ended there. */
const isBehind = (row: ChatSummary | undefined, { turn }: RecordedWork): boolean =>
  turn === null ? row?.chatStatus?.lastEnd !== undefined : turn.outcome === null;

function liveState({ row, state }: Seen, held: RoundState | undefined): RoundState {
  const status = row?.chatStatus;
  if (state === 'pending') {
    return status?.state === 'waiting_for_sign_in' ? 'AUTH_REQUIRED' : 'INPUT_REQUIRED';
  }
  if (status !== undefined && AWAY.has(status.state)) return held ?? 'WORKING';
  // Held up by a usage limit it waits for the person; by anything else it tries again by itself.
  if (state === 'done' && status?.state === 'paused' && status.limit) return 'INPUT_REQUIRED';
  return 'WORKING';
}

/** The chat's latest turn, when it began after the turn and seq a round ended at. */
const turnAfter = (
  { turn }: RecordedWork,
  lastTurn: string | null,
  through: number,
): RecordedWork['turn'] =>
  turn !== null && turn.id !== lastTurn && turn.after >= through ? turn : null;

function endOf(
  { item, row, work }: Seen,
  round: Round,
  watched: boolean,
): Pick<Round, 'state' | 'ended'> & Partial<Pick<Round, 'result'>> {
  const turn = turnAfter(work, round.afterTurn, round.afterSeq);
  // `interrupted` is the computer going down in the middle of it.
  const broke = turn?.outcome === 'failed' || turn?.outcome === 'interrupted';
  if (broke || row?.chatStatus?.state === 'failed') return { state: 'FAILED', ended: 'failed' };
  const post = item.posts.at(-1);
  if (post?.needs === null && post.at > round.afterAt) {
    return { state: 'COMPLETED', ended: 'finished', result: post };
  }
  if (turn?.outcome === 'stopped' || (watched && isGone(row))) {
    return { state: 'CANCELED', ended: 'canceled' };
  }
  return { state: 'COMPLETED', ended: 'stopped' };
}

/**
 * The item's round as its chat now stands: `last` carried on, or the one after it. Null when `last` has ended and
 * nothing has happened since. `endedAt` is when `last` ended.
 */
export function roundOf(last: Round | undefined, endedAt: number, seen: Seen): Round | null {
  const { row, state, work } = seen;
  const live = last !== undefined && last.ended === null;
  const behind = isBehind(row, work);
  const atRest = state === 'done' && (isGone(row) || row?.chatStatus?.state !== 'paused');
  if (last !== undefined && !live && atRest) {
    const worked =
      work.turn === null ? behind : turnAfter(work, last.lastTurn, last.through!) !== null;
    if (!worked) return null;
  }
  const round: Round = {
    state: 'WORKING',
    ended: null,
    result: null,
    reason: null,
    offline: false,
    afterTurn: live ? last.afterTurn : (last?.lastTurn ?? null),
    afterSeq: live ? last.afterSeq : (last?.through ?? -1),
    afterAt: live ? last.afterAt : endedAt,
    lastTurn: null,
    through: null,
    said: null,
  };
  if (work.said !== null && work.said > round.afterSeq) round.said = work.said;
  const status = row?.chatStatus;
  if (status?.state === 'failed' || status?.state === 'paused') {
    round.reason = status.message ?? null;
  }
  // A chat reads as at rest before its last messages are in the record. One first seen at rest, or put away, is not waited for.
  if (atRest && (last === undefined || isGone(row) || !behind)) {
    return {
      ...round,
      ...endOf(seen, round, live),
      lastTurn: row?.chatStatus?.turnId ?? work.turn?.id ?? null,
      through: work.through,
    };
  }
  return {
    ...round,
    state: liveState(seen, live ? last.state : undefined),
    offline: status?.away === 'offline',
  };
}
