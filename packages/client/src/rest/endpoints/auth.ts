import { type SignInContext } from '@patch/wire';
import { ApiError, request, requestUnrenewed } from '../request.js';

/** The ceiling on a renewal: the socket's redial waits on it, so it has to end. */
const RENEWAL_TIMEOUT_MS = 30_000;

export const authApi = {
  me: () =>
    request<{
      account: { accountId: string; userPublicKey: string; createdAt: number };
      // The server resolves this from the registry by the bearer's surfaceId.
      // It can legitimately be absent (Fastify omits an `undefined` value) — e.g.
      // a freshly minted credential whose surface the running server hasn't
      // reloaded yet — so it is optional and every read must chain through it.
      surface?: {
        surfaceId: string;
        surfaceKind: string;
        label: string;
        issuedAt: number;
      };
    }>('/api/auth/me'),
  /** Answer a `device.log_request` with the developer log, or with why it could not be read. */
  deviceLogUpload: (requestId: string, body: { content: string } | { error: string }) =>
    request<{ ok: true }>(`/api/devices/log-upload/${encodeURIComponent(requestId)}`, {
      method: 'POST',
      body,
    }),
  // Revoke the current surface (self, no id) or a specific surface id.
  revoke: (id?: string) =>
    request<{ ok: true }>('/api/auth/revoke', {
      method: 'POST',
      repeatable: true,
      ...(id ? { body: { id } } : {}),
    }),
  // PUT /api/auth/folders — replace the account's configured launch-folder list.
  setProjectFolders: (folders: string[]) =>
    request<{ folders: string[] }>('/api/auth/folders', {
      method: 'PUT',
      body: { folders },
    }),
  /** A fresh credential for an expired one, proved with the device key it is bound to (spec/10 § Renewal). */
  renewCredential: (body: { credential: string; at: number; signature: string }) =>
    // Not `request`: the renewal is what a 401 there would wait for.
    requestUnrenewed<{ credential: string }>('/api/auth/renew', {
      method: 'POST',
      body,
      timeoutMs: RENEWAL_TIMEOUT_MS,
    }),
  /** Bind the live credential to this device's key, so it renews when it runs out. */
  registerDeviceKey: (body: { publicKey: string; at: number; signature: string }) =>
    request<{ credential: string }>('/api/auth/device-key', { method: 'POST', body }),
  signInPending: () =>
    request<{
      requests: { id: string; label: string; expiresAt: number; context: SignInContext }[];
    }>('/api/auth/signin/pending'),
  signInApprove: (id: string) =>
    request<{ code: string; label: string }>(`/api/auth/signin/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
    }),
  signInDeny: (id: string) =>
    request<{ ok: true }>(`/api/auth/signin/${encodeURIComponent(id)}/deny`, {
      method: 'POST',
      repeatable: true,
    }),
  // Settings → Add a voice device or a screen: a long-lived device token, shown once.
  addDevice: (kind: 'voice-device' | 'screen' | 'tv', label: string) =>
    request<{ surfaceId: string; label: string; token: string; serverUrl: string | null }>(
      '/api/devices',
      { method: 'POST', body: { kind, label } },
    ),
  // Settings → Devices → TV (spec/16 § TV): the bedtime and PIN the TV keeps.
  tv: () =>
    request<{
      bedtimeStart: string;
      bedtimeEnd: string;
      bedtimeEndIsDefault: boolean;
      pinSet: boolean;
      lockedReason: string | null;
      problem: string | null;
      tvs: { id: string; label: string; online: boolean }[];
    }>('/api/tv'),
  setTvBedtime: (start: string, end: string | null) =>
    request<{ ok: true }>('/api/tv/bedtime', { method: 'PUT', body: { start, end } }),
  setTvPin: (pin: string) => request<{ ok: true }>('/api/tv/pin', { method: 'PUT', body: { pin } }),
  // `short` also asks for the six-character code a person types on a new computer.
  surfacePairStart: (short?: boolean) =>
    request<{ nonce: string; expiresAt: number; uri?: string; code?: string }>(
      '/api/auth/pair/start',
      short ? { method: 'POST', body: { short: true } } : { method: 'POST' },
    ),
  /** A code only Patch Voice can redeem (spec/10 § Surface linking). */
  voiceAppPairStart: () =>
    request<{ nonce: string; expiresAt: number; uri?: string }>('/api/auth/pair/start', {
      method: 'POST',
      body: { clientType: 'surface-voice-app' },
    }),
};

/** The sign-in approval's calls (`useSignInStore`'s `allow` / `deny` / `cancel` / `refresh`). */
export const signInApi = {
  signInPending: authApi.signInPending,
  signInApprove: authApi.signInApprove,
  signInDeny: authApi.signInDeny,
  isGone: (e: unknown): boolean => e instanceof ApiError && e.status === 404,
};
