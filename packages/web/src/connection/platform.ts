import { WIRE_PROTOCOL_VERSION, type WireEvent } from '@patch/wire';
import type { ConnectionPlatform } from '@patch/client';
import { BUILD_INFO } from '../lib/buildInfo.js';
import { loadCredential } from '../lib/credential.js';
import { getDesktopBridge } from '../lib/desktopBridge.js';
import { deviceIdentity } from '../lib/deviceIdentity.js';
import { ensureDeviceKey, renewSession } from '../lib/renewCredential.js';
import { serverWsUrl } from '../lib/serverOrigin.js';
import { useUiStore } from '../stores/uiStore.js';
import { webClientUpdate } from './clientUpdate.js';

/** Announced on `window` when the server has refused this surface for good; the shell drops the credential and shows sign-in. */
export const CREDENTIAL_REJECTED_EVENT = 'patch:credential-rejected';

function hello(credential: string): WireEvent {
  // Report the bundle THIS surface booted from, so the server can tell one on an old bundle from one on the current deploy.
  const shellVersion = getDesktopBridge()?.shellVersion;
  return {
    type: 'hello',
    clientType: 'surface-web',
    clientVersion: BUILD_INFO.version,
    protocol: WIRE_PROTOCOL_VERSION,
    clientGitSha: BUILD_INFO.gitSha,
    clientBuiltAt: BUILD_INFO.builtAt,
    ...(shellVersion ? { clientNativeVersion: shellVersion } : {}),
    auth: credential,
    ...deviceIdentity(),
  };
}

export const webConnectionPlatform: ConnectionPlatform = {
  socketUrl: () => serverWsUrl('/ws'),
  hello,
  credential: {
    load: loadCredential,
    renew: renewSession,
    ensureDeviceKey,
    refused: (reason) =>
      window.dispatchEvent(new CustomEvent(CREDENTIAL_REJECTED_EVENT, { detail: reason })),
  },
  appActive: {
    isActive: () => !document.hidden,
    subscribe(listener) {
      const onChange = (): void => listener(!document.hidden);
      document.addEventListener('visibilitychange', onChange);
      return () => document.removeEventListener('visibilitychange', onChange);
    },
  },
  surfaceNoun: 'device',
  report: {
    error: (title, opts) => useUiStore.getState().pushError(title, opts),
    endCondition: (condition) => useUiStore.getState().endCondition(condition),
  },
  clientUpdate: webClientUpdate,
};
