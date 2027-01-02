import type { CheckState } from '@patch/wire';
import { createAccountStore } from '../stores/accountStore.js';
import type { CheckRefused, CheckStop } from './words.js';

/** Where one card's answer stands: being checked, sent and waiting for the host, or stopped. */
export type Answering = 'checking' | 'sent' | CheckStop | CheckRefused;

interface CheckStoreState {
  server: CheckState | null;
  answering: Record<string, Answering>;
}

export const useCheckStore = createAccountStore<CheckStoreState>(() => ({
  server: null,
  answering: {},
}));

export function setAnswering(requestId: string, to: Answering | null): void {
  useCheckStore.setState((s) => {
    const { [requestId]: _gone, ...rest } = s.answering;
    return { answering: to === null ? rest : { ...rest, [requestId]: to } };
  });
}
