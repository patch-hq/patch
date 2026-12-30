import type { CheckPendingRequest, CheckState } from '@patch/wire';
import { createAccountStore } from '../stores/accountStore.js';
import type { CheckRefused, CheckStop } from './words.js';

/** Where one card's answer stands: being checked, sent and waiting for the host, or stopped. */
export type Answering = 'checking' | 'sent' | CheckStop | CheckRefused;

/** This device's own ask to be allowed to approve. */
export type Join = { phase: 'checking' } | { phase: 'waiting'; id: string };

interface CheckStoreState {
  server: CheckState | null;
  /** Other devices asking to be allowed. */
  requests: CheckPendingRequest[];
  answering: Record<string, Answering>;
  join: Join | null;
  /** What became of this device's ask, until the next check begins. */
  notice: string | null;
}

export const useCheckStore = createAccountStore<CheckStoreState>(() => ({
  server: null,
  requests: [],
  answering: {},
  join: null,
  notice: null,
}));

export function setAnswering(requestId: string, to: Answering | null): void {
  useCheckStore.setState((s) => {
    const { [requestId]: _gone, ...rest } = s.answering;
    return { answering: to === null ? rest : { ...rest, [requestId]: to } };
  });
}
