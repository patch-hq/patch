// The phone's REST client: the shared endpoints, and the ones only the phone calls.

import { api as shared, request, requestUnrenewed, type RequestOptions } from '@patch/client';

export { ApiError, isHostOffline } from '@patch/client';

/** A crash the phone caught, as the server's client-crash-routes schema takes it. */
export interface CrashReport {
  source: 'boundary' | 'global' | 'native' | 'stall';
  message: string;
  stack?: string;
  componentStack?: string;
  chatId?: string;
  route?: string;
  fatal?: boolean;
  build?: string;
  occurredAt: number;
}

const own = {
  pushRegister: (token: string, fresh = false, ringsNatively = false, ringsTimers = false) =>
    request<unknown>('/api/auth/push/register', {
      method: 'POST',
      // Registering the same token again changes nothing, so a drop is waited out.
      repeatable: true,
      body: {
        token,
        platform: 'android-expo',
        ...(fresh ? { fresh } : {}),
        ...(ringsNatively ? { ringsNatively } : {}),
        ...(ringsTimers ? { ringsTimers } : {}),
      },
    }),
  /** Drop this device's push token (the master Notifications switch is off). */
  pushUnregister: () => request<unknown>('/api/auth/push/register', { method: 'DELETE' }),
  /** Asked of the server the code names, `to`, which this phone is not paired to yet. */
  pairComplete: (
    body: {
      nonce: string;
      devicePublicKey: string;
      clientType: 'surface-mobile' | 'surface-voice-app';
      deviceId: string;
      label: string;
    },
    to: NonNullable<RequestOptions['to']>,
  ) =>
    requestUnrenewed<{ credential: string; accountId: string; surfaceId: string }>(
      '/api/auth/pair/complete',
      { method: 'POST', body, to },
    ),
  /** Report a caught crash to the server (`POST /api/client-crashes`). */
  reportCrash: (report: CrashReport) =>
    request<{ ok: true }>('/api/client-crashes', { method: 'POST', body: report }),
};

/** The shared endpoints, then this surface's own. The shared ones are looked up when called, so each is one function whoever reaches it. */
export const api = Object.assign(Object.create(shared) as typeof shared, own);
