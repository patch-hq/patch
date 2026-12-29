// Whether a chat is active, as the app that tied an item to it is told: it is
// working, or something is due to wake it. A chat waiting on the person, or on
// nothing, is not.

import type { ChatSummary } from '@patch/wire';
import { pendingWork } from '../pending-work.js';

const WORKING: ReadonlySet<string> = new Set(['running', 'queued_offline', 'host_restarting']);
/** Nothing here moves on its own until the person does something or the computer is back. */
const HALTED: ReadonlySet<string> = new Set([
  'waiting_for_user',
  'waiting_for_sign_in',
  'host_offline',
  'failed',
]);

export function isActive(row: ChatSummary | undefined): boolean {
  if (!row || row.status === 'archived' || row.status === 'deleted') return false;
  const state = row.chatStatus?.state;
  if (state !== undefined && WORKING.has(state)) return true;
  if (state !== undefined && HALTED.has(state)) return false;
  // Paused at a usage limit: it carries on by itself only when the host says when.
  if (state === 'paused') return row.chatStatus?.limit?.resumeAt !== undefined;
  const { wake, goal, watches, agents } = pendingWork(row);
  return wake !== null || goal !== null || (watches ?? 0) > 0 || (agents ?? 0) > 0;
}
