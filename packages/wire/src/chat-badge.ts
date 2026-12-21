// The badge a chat row draws (spec/14 § Status badges, spec/15 § Status badges).
// Web and phone share this one derivation and one tone per badge; each maps a
// tone to its own colour token.

import { isHostAway } from './chat-status-label.js';
import type { ChatStatusInfo } from './events.js';
import { goalSetOpen, type GoalSetView } from './goals.js';

export type DisplayBadge =
  | 'working'
  | 'permission'
  | 'errored'
  | 'signin'
  | 'done'
  | 'paused'
  | 'away'
  | 'agents'
  | 'background'
  | 'monitoring'
  | 'read';

export type BadgeTone = 'working' | 'permission' | 'accent' | 'danger' | 'muted';

export const BADGE_TONE: Record<DisplayBadge, BadgeTone> = {
  working: 'working',
  permission: 'permission',
  signin: 'permission',
  done: 'accent',
  errored: 'danger',
  away: 'muted',
  paused: 'muted',
  agents: 'muted',
  background: 'muted',
  monitoring: 'muted',
  read: 'muted',
};

/** What a row must carry for its badge: the server's status and read mark, and the quiet work it reports. */
export interface BadgeRow {
  chatStatus?: ChatStatusInfo | null;
  lastMessageSeq?: number;
  readSeq?: number;
  runningAgents?: number | null;
  backgroundTasks?: number | null;
  pendingWake?: unknown;
  goalSet?: Pick<GoalSetView, 'phase'> | null;
}

/** An agent message the account has not read. A row with no message or no mark is not unread. */
export function isUnread(row: Pick<BadgeRow, 'lastMessageSeq' | 'readSeq'>): boolean {
  return (
    row.lastMessageSeq !== undefined &&
    row.readSeq !== undefined &&
    row.lastMessageSeq > row.readSeq
  );
}

/** A finished turn is only something to read once the chat's goal is met, ruled impossible or needs the user. */
function readyToRead(row: BadgeRow): boolean {
  return isUnread(row) && (!goalSetOpen(row.goalSet) || row.goalSet!.phase === 'needs_you');
}

/**
 * The badge for a row. What the chat is doing is the server's status alone; the
 * row adds the account's read mark, the quiet work the server reports and the
 * goal still being pursued. A state the user must act on or wait out, or running
 * sub-agents, outrank an unread mark.
 */
export function deriveBadge(row: BadgeRow): DisplayBadge {
  switch (row.chatStatus?.state) {
    case 'waiting_for_user':
      return 'permission';
    case 'failed':
      return 'errored';
    case 'waiting_for_sign_in':
      return 'signin';
    case 'running':
      return 'working';
  }
  if (isHostAway(row.chatStatus)) return 'away';
  // Only a positive count is work in flight; null is "nobody measured". A chat
  // whose sub-agents are still going has not finished, so it is not unread yet.
  if (typeof row.runningAgents === 'number' && row.runningAgents > 0) return 'agents';
  if (readyToRead(row)) return 'done';
  if (row.chatStatus?.state === 'paused') return 'paused';
  if (typeof row.backgroundTasks === 'number' && row.backgroundTasks > 0) return 'background';
  if (row.pendingWake) return 'monitoring';
  return 'read';
}
