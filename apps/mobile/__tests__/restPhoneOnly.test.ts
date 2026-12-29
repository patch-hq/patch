// The endpoints only the phone calls; the shared ones are tested in @patch/client.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { api } from '../src/api/rest';
import { clearCredential, saveCredential } from '../src/lib/credential';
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

  it('completes pairing with the new server alone, and reports a crash', async () => {
    const pair = {
      nonce: 'n',
      devicePublicKey: 'k',
      clientType: 'surface-mobile' as const,
      deviceId: 'd',
      label: 'Pixel',
    };
    const server = { origin: 'https://new.example', fetch: vi.fn(async () => new Response('{}')) };
    saveCredential('a.b.c');
    await api.pairComplete(pair, server);
    expect(fetchMock).not.toHaveBeenCalled();
    const [url, init] = server.fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://new.example/api/auth/pair/complete');
    expect(JSON.parse(init.body as string)).toEqual(pair);
    // Neither the credential of the server it had, nor a proof of it.
    expect([...(init.headers as Headers).keys()]).toEqual(['content-type']);
    const crash = { source: 'global' as const, message: 'boom', occurredAt: 1 };
    await api.reportCrash(crash);
    expect(sent()).toEqual({ url: '/api/client-crashes', method: 'POST', body: crash });
  });
});
