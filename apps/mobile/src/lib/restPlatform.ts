import {
  credentialRenewal,
  usePresenceStore,
  type CredentialPlatform,
  type RequestBody,
  type RestPlatform,
} from '@patch/client';
import { errorCopy } from '@patch/wire';
import { getRoute } from '../config';
import { useUiStore } from '../stores/uiStore';
import { clearCredential, loadCredential, saveCredential } from './credential';
import { holdRefusalWhileCheckingLink } from './credentialLink';
import { multipartBody } from './multipart';
import { getOrCreateDeviceKeypair, signWithDeviceKey } from './deviceKey';

const renewal = credentialRenewal({
  loadCredential,
  saveCredential,
  devicePublicKey: () => getOrCreateDeviceKeypair().publicKey,
  sign: signWithDeviceKey,
});

/** The refused credential is dropped (it can never work again), the app goes back to pairing with a reason, and a sign-out is said once on that screen. A device that never had one has nothing to drop. */
function sayUnauthenticated(reason: string, neverLinked: boolean): void {
  if (!neverLinked) clearCredential();
  usePresenceStore.getState().setAuthRejected(reason);
  usePresenceStore.getState().setConnection('unauthenticated');
  if (neverLinked)
    useUiStore.getState().pushError(errorCopy.title('notConnected'), { detail: reason });
}

export const mobileCredentialPlatform: CredentialPlatform = {
  load: loadCredential,
  renew: renewal.renew,
  ensureDeviceKey: renewal.ensureDeviceKey,
  // A link being checked can be the cause: the server retires the old surface the moment the new credential says hello.
  refused(reason, { neverLinked }) {
    if (!holdRefusalWhileCheckingLink(() => sayUnauthenticated(reason, neverLinked)))
      sayUnauthenticated(reason, neverLinked);
  },
};

export const mobileRestPlatform: RestPlatform = {
  surfaceKind: 'mobile',
  async multipart(fields, parts) {
    const files = parts.map((part) => {
      if (part.source instanceof Blob) throw new Error(`${part.name}: the phone uploads a file`);
      return { field: part.field, name: part.name, ...part.source };
    });
    const { body, contentType } = await multipartBody(fields, ...files);
    return { body: body as RequestBody, headers: { 'content-type': contentType } };
  },
  // Expo's fetch is the one whose response body can be read as it arrives.
  streamFetch: async (input, init) =>
    (await import('expo/fetch')).fetch(
      input as string,
      init as never,
    ) as unknown as Promise<Response>,
  reportsUploads: () => getRoute()?.kind !== 'relay',
};
