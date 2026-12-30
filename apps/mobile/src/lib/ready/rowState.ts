import { deriveBadge } from '@patch/wire';
import { needsAttention, type ChatRow } from '@patch/client';

export type ReadyState = 'ready' | 'waiting' | 'failed';

export function readyState(row: ChatRow): ReadyState {
  const badge = deriveBadge(row);
  if (badge === 'permission') return 'waiting';
  return badge === 'errored' ? 'failed' : 'ready';
}

/** What a home-screen widget draws beside a chat: why it is ready, or that it is running or read. */
export type HomeState = ReadyState | 'running' | 'read';

export function homeState(row: ChatRow): HomeState {
  if (needsAttention(row)) return readyState(row);
  const badge = deriveBadge(row);
  return badge === 'working' || badge === 'agents' ? 'running' : 'read';
}

export const READY_LABEL: Record<ReadyState, string> = {
  ready: 'Ready',
  waiting: 'Waiting on you',
  failed: 'Failed',
};
