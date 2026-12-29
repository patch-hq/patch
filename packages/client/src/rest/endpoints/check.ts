import type {
  CheckChallengeAnswer,
  CheckChallengeBody,
  CheckRequestBody,
  CheckState,
} from '@patch/wire';
import { request } from '../request.js';

/** The device check's own calls (spec/10 § Device check). Allowing a device is a checked route: `request` proves it. */
export const checkApi = {
  checkState: () => request<CheckState>('/api/check/state'),
  checkChallenge: (body: CheckChallengeBody) =>
    request<CheckChallengeAnswer>('/api/check/challenge', { method: 'POST', body }),
  checkAsk: (body: CheckRequestBody) =>
    request<{ id: string; expiresAt: number }>('/api/check/requests', { method: 'POST', body }),
  checkAllow: (id: string) =>
    request<{ ok: true }>(`/api/check/requests/${encodeURIComponent(id)}/allow`, {
      method: 'POST',
    }),
  checkDeny: (id: string) =>
    request<{ ok: true }>(`/api/check/requests/${encodeURIComponent(id)}/deny`, {
      method: 'POST',
    }),
};
