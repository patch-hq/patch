import type { CheckChallengeAnswer, CheckChallengeBody, CheckState } from '@patch/wire';
import { request } from '../request.js';

/** The device check's own calls (spec/10 § Device check). */
export const checkApi = {
  checkState: () => request<CheckState>('/api/check/state'),
  checkChallenge: (body: CheckChallengeBody) =>
    request<CheckChallengeAnswer>('/api/check/challenge', { method: 'POST', body }),
};
