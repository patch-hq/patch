// Render coverage for the QR pairing screen (app/pair.tsx — spec/05-surfaces.md
// § Canonical QR payload, spec/10-auth.md § Surface linking). Covers the three
// permission states (not-yet-decided / denied / granted) and the scan handler:
// success (parse → device keypair → pairComplete → saveCredential → navigate),
// re-entrancy guard (a second scan while one is in flight is ignored), and the
// NO-FALLBACK failure path (any pairComplete error surfaces via Alert.alert,
// never silently swallowed).
//
// parsePairingPayload and getOrCreateDeviceKeypair are exercised for REAL (both
// are pure/deterministic under the expo-crypto + MMKV stubs, already covered in
// their own unit tests) — only the network (api.pairComplete) and credential
// persistence are mocked, so this file pins pair.tsx's OWN wiring.

import { lastFailure } from './helpers/errorTitle';
import { usePresenceStore } from '@patch/client';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  renderRN,
  update,
  findHost,
  byTestId,
  byType,
  hasText,
  textOf,
  actSync,
  actAsync,
} from './testUtils/render';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import {
  __getLastAlert,
  __clearLastAlert,
  __getShared,
  __resetShare,
  __pressBack,
  __getSettingsOpened,
} from './stubs/react-native';
import { __setCameraPermission } from './stubs/expo-camera';

const { pairCompleteMock } = vi.hoisted(() => ({ pairCompleteMock: vi.fn() }));
vi.mock('../src/api/rest', () => ({ api: { pairComplete: pairCompleteMock } }));

const { saveCredentialMock } = vi.hoisted(() => ({ saveCredentialMock: vi.fn() }));
vi.mock('../src/lib/credential', async () => {
  const actual =
    await vi.importActual<typeof import('../src/lib/credential')>('../src/lib/credential');
  return { ...actual, saveCredential: saveCredentialMock };
});

const { bootstrapMock, teardownMock } = vi.hoisted(() => ({
  bootstrapMock: vi.fn(async () => {}),
  teardownMock: vi.fn(),
}));
vi.mock('../src/lib/bootstrap', () => ({ bootstrap: bootstrapMock, teardown: teardownMock }));
import Pair from '../app/pair';
import { loadCredential } from '../src/lib/credential';

// The camera opens only from Scan code on the welcome screen.
function renderScanner(): ReturnType<typeof renderRN> {
  const r = renderRN(<Pair />);
  actSync(() => {
    findHost(r.root, byTestId('pair-scan')).props.onPress();
  });
  return r;
}

const NONCE_URL = 'patch-pair://patch.example.dev?nonce=abc123';

beforeEach(() => {
  __resetRouterMock();
  __clearLastAlert();
  __setCameraPermission(null);
  bootstrapMock.mockClear();
  teardownMock.mockClear();
  pairCompleteMock.mockReset();
  saveCredentialMock.mockReset();
});

describe('Pair — welcome screen', () => {
  it('opens on the welcome screen, not the camera, whatever the permission', () => {
    for (const perm of [null, { granted: false }, { granted: true }]) {
      __setCameraPermission(perm);
      const r = renderRN(<Pair />);
      expect(findHost(r.root, byTestId('pair-welcome'))).toBeTruthy();
      expect(() => findHost(r.root, byType('CameraView'))).toThrow();
    }
  });

  it('says what Patch is and the two steps', () => {
    const r = renderRN(<Pair />);
    expect(hasText(r.root, 'Patch')).toBe(true);
    expect(
      hasText(r.root, 'AI agents that run on your computer. Follow and answer them from here.'),
    ).toBe(true);
    expect(hasText(r.root, 'Install Patch on your computer')).toBe(true);
    expect(hasText(r.root, 'patchhq.dev')).toBe(true);
    expect(hasText(r.root, 'Pair this phone')).toBe(true);
    expect(hasText(r.root, 'Scan the code your computer shows')).toBe(true);
    expect(hasText(r.root, 'Scan code')).toBe(true);
    expect(hasText(r.root, 'Share the link')).toBe(true);
  });

  it('Scan code opens the camera and Android back returns to the welcome screen', () => {
    __setCameraPermission({ granted: true });
    const r = renderScanner();
    expect(findHost(r.root, byType('CameraView'))).toBeTruthy();
    actSync(() => {
      expect(__pressBack()).toBe(true);
    });
    expect(findHost(r.root, byTestId('pair-welcome'))).toBeTruthy();
  });

  it('Share the link hands the site address to the share sheet', async () => {
    __resetShare();
    const r = renderRN(<Pair />);
    await actAsync(async () => {
      findHost(r.root, byTestId('pair-share')).props.onPress();
    });
    expect(__getShared()).toEqual([{ message: 'https://patchhq.dev' }]);
  });

  it('a share that fails says so', async () => {
    __resetShare(new Error('no share targets'));
    const r = renderRN(<Pair />);
    await actAsync(async () => {
      findHost(r.root, byTestId('pair-share')).props.onPress();
    });
    expect(lastFailure()?.title).toBe('Share failed');
    __resetShare();
  });
});

describe('Pair — permission states', () => {
  it('shows a blank loading view while permission is not yet decided (perm === null)', () => {
    const r = renderScanner();
    expect(findHost(r.root, byTestId('pair-permission-loading'))).toBeTruthy();
  });

  it('shows the "grant access" prompt when permission was denied', () => {
    __setCameraPermission({ granted: false });
    const r = renderScanner();
    expect(hasText(r.root, 'Camera permission needed')).toBe(true);
    expect(hasText(r.root, 'Grant camera access')).toBe(true);
  });

  it('tapping "Grant camera access" requests permission and re-renders the camera once granted', async () => {
    __setCameraPermission({ granted: false });
    const r = renderScanner();
    const grantButton = findHost(
      r.root,
      (i) => byType('Pressable')(i) && textOf(i) === 'Grant camera access',
    );
    await actAsync(() => {
      (grantButton.props as { onPress: () => void }).onPress();
    });
    update(r, <Pair />);
    expect(findHost(r.root, byType('CameraView'))).toBeTruthy();
  });

  it('renders the CameraView + instructions once permission is granted', () => {
    __setCameraPermission({ granted: true });
    const r = renderScanner();
    expect(findHost(r.root, byType('CameraView'))).toBeTruthy();
    expect(hasText(r.root, 'On your computer')).toBe(true);
    expect(hasText(r.root, 'Settings → Linked devices → Link a device')).toBe(true);
  });
});

describe('Pair — scan handling', () => {
  beforeEach(() => {
    __setCameraPermission({ granted: true });
  });

  it('a successful scan pairs, saves the credential, and navigates to the chats tab', async () => {
    pairCompleteMock.mockResolvedValue({ credential: 'jwt.token.here' });
    const r = renderScanner();
    const camera = findHost(r.root, byType('CameraView'));
    await actAsync(async () => {
      await (camera.props as { onBarcodeScanned: (r: { data: string }) => void }).onBarcodeScanned({
        data: NONCE_URL,
      });
    });
    expect(pairCompleteMock).toHaveBeenCalledWith(
      expect.objectContaining({
        nonce: 'abc123',
        clientType: 'surface-mobile',
        deviceId: 'android-app-scoped-id',
        label: 'Fairphone 4',
      }),
    );
    await vi.waitFor(() => expect(loadCredential()).toBe('jwt.token.here'));
    expect(routerMock.replace).toHaveBeenCalledWith('/(tabs)/chats');
  });

  it('ignores a second scan while the first is still in flight (re-entrancy guard)', async () => {
    let resolvePair!: (v: { credential: string }) => void;
    pairCompleteMock.mockReturnValue(
      new Promise((resolve) => {
        resolvePair = resolve;
      }),
    );
    const r = renderScanner();
    const camera = findHost(r.root, byType('CameraView'));
    // First scan: `setScanned(true)` runs synchronously before the first
    // await inside onScan, so a sync act() flushes it — `scanned` is true
    // by the time the second scan's guard check runs.
    actSync(() => {
      void (camera.props as { onBarcodeScanned: (r: { data: string }) => void }).onBarcodeScanned({
        data: NONCE_URL,
      });
    });
    actSync(() => {
      void (camera.props as { onBarcodeScanned: (r: { data: string }) => void }).onBarcodeScanned({
        data: NONCE_URL,
      });
    });
    await actAsync(async () => {
      resolvePair({ credential: 'jwt.token.here' });
    });
    expect(pairCompleteMock).toHaveBeenCalledTimes(1);
  });

  it('the camera reporting the same code twice in one frame pairs once (the nonce is single-use)', async () => {
    pairCompleteMock.mockResolvedValue({ credential: 'jwt.token.here' });
    const r = renderScanner();
    const camera = findHost(r.root, byType('CameraView'));
    const scan = (camera.props as { onBarcodeScanned: (r: { data: string }) => void })
      .onBarcodeScanned;
    // Both calls land before React re-renders, so state cannot be the guard.
    await actAsync(async () => {
      scan({ data: NONCE_URL });
      scan({ data: NONCE_URL });
    });
    expect(pairCompleteMock).toHaveBeenCalledTimes(1);
  });

  it('a non-Patch QR says so inline, once, with no alert and no raw parser message', async () => {
    const r = renderScanner();
    const camera = findHost(r.root, byType('CameraView'));
    const scan = (data: string): Promise<void> =>
      actAsync(async () => {
        await (
          camera.props as { onBarcodeScanned: (r: { data: string }) => void }
        ).onBarcodeScanned({ data });
      });
    await scan('not-a-pairing-qr');
    expect(__getLastAlert()).toBeNull();
    expect(textOf(findHost(r.root, byTestId('pair-problem')))).toBe('That’s not a Patch code');
    expect(hasText(r.root, 'patch-pair://')).toBe(false);
    expect(saveCredentialMock).not.toHaveBeenCalled();
    expect(routerMock.replace).not.toHaveBeenCalled();
    // The next frames show the same code: nothing new happens.
    await scan('not-a-pairing-qr');
    await scan('another-wrong-code');
    expect(__getLastAlert()).toBeNull();
    expect(pairCompleteMock).not.toHaveBeenCalled();
  });

  it('listens again once the cooldown has passed, and pairs a real code', async () => {
    vi.useFakeTimers();
    try {
      const r = renderScanner();
      const camera = findHost(r.root, byType('CameraView'));
      const scan = (data: string): Promise<void> =>
        actAsync(async () => {
          await (
            camera.props as { onBarcodeScanned: (r: { data: string }) => void }
          ).onBarcodeScanned({ data });
        });
      await scan('not-a-pairing-qr');
      pairCompleteMock.mockResolvedValue({ credential: 'jwt.token.here' });
      await scan(NONCE_URL);
      expect(pairCompleteMock).not.toHaveBeenCalled();
      vi.advanceTimersByTime(3000);
      await scan(NONCE_URL);
      await vi.waitFor(() => expect(loadCredential()).toBe('jwt.token.here'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('a pairComplete failure is said inline, where the code was asked for', async () => {
    pairCompleteMock.mockRejectedValue(new Error('nonce expired'));
    const r = renderScanner();
    const camera = findHost(r.root, byType('CameraView'));
    await actAsync(async () => {
      await (camera.props as { onBarcodeScanned: (r: { data: string }) => void }).onBarcodeScanned({
        data: NONCE_URL,
      });
    });
    expect(__getLastAlert()).toBeNull();
    expect(textOf(findHost(r.root, byTestId('pair-problem')))).toBe('nonce expired');
  });
});

describe('Pair — where the code says the server is', () => {
  beforeEach(async () => {
    (await import('./stubs/mmkv')).__clearAllMmkv();
    __setCameraPermission({ granted: true });
  });

  async function scan(r: ReturnType<typeof renderRN>, data: string): Promise<void> {
    const camera = findHost(r.root, byType('CameraView'));
    await actAsync(async () => {
      await (camera.props as { onBarcodeScanned: (r: { data: string }) => void }).onBarcodeScanned({
        data,
      });
    });
  }

  it('takes a direct server from the code and keeps it once pairing has worked', async () => {
    const { getRoute } = await import('../src/config');
    pairCompleteMock.mockResolvedValue({ credential: 'jwt.token.here' });
    await scan(renderScanner(), 'patch-pair://my-server.example.com?nonce=n1');
    expect(getRoute()).toEqual({ kind: 'direct', url: 'https://my-server.example.com' });
  });

  it('reads plain http from the code', async () => {
    const { getRoute } = await import('../src/config');
    pairCompleteMock.mockResolvedValue({ credential: 'jwt.token.here' });
    await scan(renderScanner(), 'patch-pair://192.168.1.20:3000?nonce=n1&s=http');
    expect(getRoute()).toEqual({ kind: 'direct', url: 'http://192.168.1.20:3000' });
  });

  it('takes a relay from the code when it names one', async () => {
    const { getRoute } = await import('../src/config');
    pairCompleteMock.mockResolvedValue({ credential: 'jwt.token.here' });
    await scan(
      renderScanner(),
      'patch-pair://?nonce=n1&relay=wss%3A%2F%2Frelay.example.com&ch=chan&pk=key',
    );
    expect(getRoute()).toEqual({
      kind: 'relay',
      relay: { url: 'wss://relay.example.com', channel: 'chan', serverKey: 'key' },
    });
  });

  it('aims the pairing call itself at the new server, then puts the old aim back if it fails', async () => {
    const { getRoute, getServerUrl } = await import('../src/config');
    let during = '';
    pairCompleteMock.mockImplementation(async () => {
      during = getServerUrl();
      throw new Error('expired');
    });
    const r = renderScanner();
    await scan(r, 'patch-pair://other.example.com?nonce=n1');
    expect(during).toBe('https://other.example.com');
    expect(getRoute()).toEqual({ kind: 'direct', url: 'https://patch.test' });
    expect(textOf(findHost(r.root, byTestId('pair-problem')))).toBe('expired');
  });

  it('leaves the phone with no route at all if it never had one and the pairing failed', async () => {
    const { getRoute, clearRoute } = await import('../src/config');
    clearRoute();
    pairCompleteMock.mockRejectedValue(new Error('expired'));
    await scan(renderScanner(), 'patch-pair://other.example.com?nonce=n1');
    expect(getRoute()).toBeNull();
  });

  it('refuses a code that names neither a server nor a relay', async () => {
    pairCompleteMock.mockResolvedValue({ credential: 'x' });
    const r = renderScanner();
    await scan(r, 'patch-pair://?nonce=n1');
    expect(textOf(findHost(r.root, byTestId('pair-problem')))).toBe('That’s not a Patch code');
    expect(pairCompleteMock).not.toHaveBeenCalled();
  });
});

it('restarts app services after a replacement server is paired', async () => {
  __setCameraPermission({ granted: true });
  pairCompleteMock.mockResolvedValue({ credential: 'new.credential.sig' });
  const r = renderScanner();
  await actAsync(async () => {
    findHost(r.root, byType('CameraView')).props.onBarcodeScanned({ data: NONCE_URL });
  });
  expect(teardownMock).toHaveBeenCalledOnce();
  expect(bootstrapMock).toHaveBeenCalledOnce();
  expect(routerMock.replace).toHaveBeenCalledWith('/(tabs)/chats');
});

describe('Pair — pasting a code when there is no server yet', () => {
  function paste(r: ReturnType<typeof renderRN>, text: string): void {
    actSync(() => {
      findHost(r.root, byTestId('pair-code-input')).props.onChangeText(text);
    });
  }

  it('offers the paste field while camera permission is denied', () => {
    __setCameraPermission({ granted: false });
    const r = renderScanner();
    expect(findHost(r.root, byTestId('pair-code-input'))).toBeTruthy();
  });

  it('offers the paste field beside the camera once Paste a code instead is tapped', () => {
    __setCameraPermission({ granted: true });
    const r = renderScanner();
    expect(hasText(r.root, 'Paste a code instead')).toBe(true);
    expect(() => findHost(r.root, byTestId('pair-code-input'))).toThrow();
    actSync(() => {
      findHost(r.root, byTestId('pair-paste-open')).props.onPress();
    });
    expect(findHost(r.root, byTestId('pair-code-input'))).toBeTruthy();
  });

  it('pairs from a pasted code exactly as a scan would', async () => {
    __setCameraPermission({ granted: false });
    pairCompleteMock.mockResolvedValue({ credential: 'jwt.token.here' });
    const r = renderScanner();
    paste(r, `  ${NONCE_URL}\n`);
    await actAsync(async () => {
      findHost(r.root, byTestId('pair-code-submit')).props.onPress();
    });
    expect(pairCompleteMock).toHaveBeenCalledWith(expect.objectContaining({ nonce: 'abc123' }));
    expect(routerMock.replace).toHaveBeenCalledWith('/(tabs)/chats');
  });

  it('surfaces a pasted code that is not a pairing code', async () => {
    __setCameraPermission({ granted: false });
    const r = renderScanner();
    paste(r, 'hello');
    await actAsync(async () => {
      findHost(r.root, byTestId('pair-code-submit')).props.onPress();
    });
    expect(__getLastAlert()).toBeNull();
    expect(textOf(findHost(r.root, byTestId('pair-problem')))).toBe('That’s not a Patch code');
    expect(pairCompleteMock).not.toHaveBeenCalled();
  });

  it('the paste field’s placeholder is the faint colour, not the colour of typed text', () => {
    __setCameraPermission({ granted: false });
    const r = renderScanner();
    const input = findHost(r.root, byTestId('pair-code-input'));
    expect(input.props.placeholderTextColor).not.toBe(
      (input.props.style as { color: string }).color,
    );
  });
});

describe('Pair — a camera permission that was refused for good', () => {
  it('offers Open settings instead of a prompt that can never appear', () => {
    __setCameraPermission({ granted: false, canAskAgain: false });
    const r = renderScanner();
    expect(hasText(r.root, 'Open settings')).toBe(true);
    expect(hasText(r.root, 'Grant camera access')).toBe(false);
    const before = __getSettingsOpened();
    actSync(() => {
      findHost(r.root, byTestId('pair-open-settings')).props.onPress();
    });
    expect(__getSettingsOpened()).toBe(before + 1);
  });

  it('still lets a pasted code in', () => {
    __setCameraPermission({ granted: false, canAskAgain: false });
    const r = renderScanner();
    expect(findHost(r.root, byTestId('pair-code-input'))).toBeTruthy();
  });
});

// A credential link is checked and adopted outside this screen
// (src/lib/credentialLink.ts); the screen moves on when the phone connects.
describe('Pair — paired by a link while on screen', () => {
  it('moves on to Chats when the phone connects', () => {
    usePresenceStore.getState().setConnection('connecting');
    renderRN(<Pair />);
    expect(routerMock.replace).not.toHaveBeenCalled();
    actSync(() => usePresenceStore.getState().setConnection('connected'));
    expect(routerMock.replace).toHaveBeenCalledWith('/(tabs)/chats');
  });

  it('stays put when it opens on a connection left standing by signing out', () => {
    usePresenceStore.getState().setConnection('connected');
    renderRN(<Pair />);
    expect(routerMock.replace).not.toHaveBeenCalled();
  });
});
