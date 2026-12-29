import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Application from 'expo-application';
import { encodePairingUri } from '@patch/wire';

const pairComplete = vi.fn();
vi.mock('../src/api/rest', () => ({ api: { pairComplete: (b: unknown) => pairComplete(b) } }));
vi.mock('../src/lib/bootstrap', () => ({
  bootstrap: vi.fn(async () => undefined),
  teardown: vi.fn(),
}));
vi.mock('../src/lib/deviceKey', async (orig) => ({
  ...(await orig<object>()),
  getOrCreateDeviceKeypair: () => ({ publicKey: 'pk' }),
}));
vi.mock('../src/lib/updateSource', () => ({ pointUpdatesAtServer: vi.fn() }));

import { pairWithCode } from '../src/lib/pairing';
import { helloFrame } from '../src/lib/hello';
import { getRoute } from '../src/config';
import { loadCredential } from '../src/lib/credential';
import { useUiStore } from '../src/stores/uiStore';
import { credentialFor } from './helpers/accountCredential';

const CREDENTIAL = credentialFor('A');

const setId = (id: string): void =>
  (Application as unknown as { __setApplicationId(id: string): void }).__setApplicationId(id);

describe('pairing', () => {
  beforeEach(() => {
    pairComplete
      .mockReset()
      .mockResolvedValue({ credential: CREDENTIAL, accountId: 'a', surfaceId: 's' });
    setId('dev.patchhq.app');
  });
  const code = encodePairingUri({ nonce: 'n1', server: 'https://patch.example' });

  it('the phone app declares surface-mobile and its plain device id', async () => {
    await pairWithCode(code);
    expect(pairComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        nonce: 'n1',
        clientType: 'surface-mobile',
        deviceId: 'android-app-scoped-id',
      }),
    );
    expect(loadCredential()).toBe(CREDENTIAL);
  });

  it('Patch Voice declares surface-voice-app and a voice: device id, but says surface-mobile in its hello', async () => {
    setId('dev.patchhq.voice');
    await pairWithCode(code);
    expect(pairComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        clientType: 'surface-voice-app',
        deviceId: 'voice:android-app-scoped-id',
      }),
    );
    const hello = helloFrame(CREDENTIAL) as unknown as { clientType: string; deviceId: string };
    expect(hello.clientType).toBe('surface-mobile');
    expect(hello.deviceId).toBe('voice:android-app-scoped-id');
  });

  it('says when its connection could not be set up after pairing', async () => {
    const { bootstrap } = await import('../src/lib/bootstrap');
    vi.mocked(bootstrap).mockRejectedValueOnce(new Error('no route'));
    await pairWithCode(code);
    await vi.waitFor(() => expect(useUiStore.getState().errors.length).toBeGreaterThan(0));
  });

  it('stays with the server it had until the new one has answered, and when it refuses', async () => {
    await pairWithCode(code);
    const had = getRoute();
    let during: unknown;
    pairComplete.mockImplementationOnce(async () => {
      during = getRoute();
      throw new Error('expired');
    });
    const other = encodePairingUri({ nonce: 'n2', server: 'https://other.example' });
    await expect(pairWithCode(other)).rejects.toThrow('expired');
    expect([during, getRoute()]).toEqual([had, had]);
    expect(loadCredential()).toBe(CREDENTIAL);
  });

  it('refuses what is not a pairing code', async () => {
    await expect(pairWithCode('nope')).rejects.toThrow();
    expect(pairComplete).not.toHaveBeenCalled();
  });
});
