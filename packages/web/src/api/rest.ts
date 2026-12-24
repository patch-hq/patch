// Web's REST client: the shared endpoints, and the ones only a browser calls.

import { ApiError, api as shared, request } from '@patch/client';
import type { HookCheckResponse } from '@patch/wire/hooks';
import { browserDeviceId } from '../lib/deviceId.js';
import { serverUrl } from '../lib/serverOrigin.js';
import { hookImages } from '../lib/hookImages.js';
import type { OutgoingFile } from '../lib/outgoingAttachments.js';

export { ApiError, isHostOffline } from '@patch/client';

const HOOK_CHECK_TIMEOUT_MS = 20_000;

const own = {
  // Sign-in by approval from another device (spec/10 § Surface linking).
  signInRequest: (label: string) =>
    request<{ id: string; secret: string; expiresAt: number }>('/api/auth/signin/request', {
      method: 'POST',
      body: { clientType: 'surface-web', deviceId: browserDeviceId(), label },
    }),
  signInState: (id: string, secret: string) =>
    request<{ state: 'pending' | 'approved' | 'denied' | 'expired' }>(
      `/api/auth/signin/${encodeURIComponent(id)}/state`,
      { headers: { 'x-signin-secret': secret } },
    ),
  /** The status `GET /api/auth/me` answers a credential not yet stored with: 200 if the server accepts it. */
  credentialStatus: async (credential: string): Promise<number> =>
    (await fetch(serverUrl('/api/auth/me'), { headers: { authorization: `Bearer ${credential}` } }))
      .status,
  signInCancel: (id: string, secret: string) =>
    request<{ ok: true }>(`/api/auth/signin/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      // Cancelling twice is cancelled.
      repeatable: true,
      body: { secret },
    }),
  signInRedeem: (id: string, secret: string, code: string) =>
    request<{ credential: string }>(`/api/auth/signin/${encodeURIComponent(id)}/redeem`, {
      method: 'POST',
      body: { secret, code },
    }),

  /** spec/20-hooks.md § Checking a message — called by the composer before send. */
  checkHooks: async (
    chatId: string,
    message: string,
    files: OutgoingFile[] = [],
  ): Promise<HookCheckResponse> => {
    // A hook check never stops a send (spec/20-hooks.md § On the user's
    // message): when the check itself can't be completed, the message goes out
    // and the reason rides on it as a failed-hook note.
    const unchecked = (error: string): HookCheckResponse => ({
      decision: 'advise',
      results: [
        { hookId: 'hook-check', hookName: 'Hook check', status: 'failed', error, durationMs: 0 },
      ],
    });
    // Nothing enabled to check against: skip the image re-encode and the
    // check round trip entirely (spec/20-hooks.md: no hooks pays no latency).
    try {
      const { hooks } = await shared.listHooks();
      if (!hooks.some((h) => h.enabled && h.when === 'user_message')) {
        return { decision: 'pass', results: [] };
      }
    } catch (err) {
      return unchecked((err as Error).message);
    }
    let prepared;
    try {
      prepared = await hookImages(files);
    } catch (err) {
      return unchecked((err as Error).message);
    }
    const { images, skipped } = prepared;
    // Bounded client-side: a stalled connection must not leave the composer on
    // Checking… forever. The server's own per-hook timeouts sit well inside this.
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), HOOK_CHECK_TIMEOUT_MS);
    try {
      const res = await request<HookCheckResponse>('/api/hooks/check', {
        method: 'POST',
        // A check changes nothing, so asking again is safe.
        repeatable: true,
        body: { chatId, message, ...(images.length > 0 ? { images } : {}) },
        signal: ctrl.signal,
      });
      if (skipped.length === 0) return res;
      const note = unchecked(skipped.join('; ')).results;
      return {
        decision: res.decision === 'block' ? 'block' : 'advise',
        results: [...res.results, ...note],
      };
    } catch (err) {
      if (ctrl.signal.aborted) return unchecked('timed out waiting for hooks');
      if (err instanceof ApiError && [502, 503, 504].includes(err.status)) {
        return unchecked(`Patch server unreachable (HTTP ${err.status}) — it may be restarting`);
      }
      return unchecked((err as Error).message);
    } finally {
      clearTimeout(timer);
    }
  },
};

/** The shared endpoints, then this surface's own. The shared ones are looked up when called, so each is one function whoever reaches it. */
export const api = Object.assign(Object.create(shared) as typeof shared, own);
