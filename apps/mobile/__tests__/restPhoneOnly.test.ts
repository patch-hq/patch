// The endpoints only the phone calls; the shared ones are tested in @patch/client.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { api } from '../src/api/rest';
import { clearCredential } from '../src/lib/credential';
import { TEST_SERVER_URL as SERVER_URL } from './stubs/mmkv';

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(
    async () => new Response('{}', { headers: { 'content-type': 'application/json' } }),
  );
  vi.stubGlobal('fetch', fetchMock);
  clearCredential();
});

function sent(): { url: string; method: string; body: unknown } {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return {
    url: url.replace(SERVER_URL, ''),
    method: init.method ?? 'GET',
    body: init.body ? JSON.parse(init.body as string) : undefined,
  };
}

describe('phone-only endpoints', () => {
  it('registers and drops the push token', async () => {
    await api.pushRegister('expo-tok', true, true);
    expect(sent()).toEqual({
      url: '/api/auth/push/register',
      method: 'POST',
      body: { token: 'expo-tok', platform: 'android-expo', fresh: true, ringsNatively: true },
    });
    await api.pushRegister('expo-tok');
    expect(sent().body).toEqual({ token: 'expo-tok', platform: 'android-expo' });
    await api.pushUnregister();
    expect(sent()).toMatchObject({ url: '/api/auth/push/register', method: 'DELETE' });
  });

  it('completes pairing and reports a crash', async () => {
    const pair = {
      nonce: 'n',
      devicePublicKey: 'k',
      clientType: 'surface-mobile' as const,
      deviceId: 'd',
      label: 'Pixel',
    };
    await api.pairComplete(pair);
    expect(sent()).toEqual({ url: '/api/auth/pair/complete', method: 'POST', body: pair });
    const crash = { source: 'global' as const, message: 'boom', occurredAt: 1 };
    await api.reportCrash(crash);
    expect(sent()).toEqual({ url: '/api/client-crashes', method: 'POST', body: crash });
  });
});
