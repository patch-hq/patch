import { deriveBadge } from '@patch/wire';
import type { ChatRow } from '../../stores/types';

export type ReadyState = 'ready' | 'waiting' | 'failed';

export function readyState(row: ChatRow): ReadyState {
  const badge = deriveBadge(row);
  if (badge === 'permission') return 'waiting';
  return badge === 'errored' ? 'failed' : 'ready';
}

export const READY_LABEL: Record<ReadyState, string> = {
  ready: 'Ready',
  waiting: 'Waiting on you',
  failed: 'Failed',
};
