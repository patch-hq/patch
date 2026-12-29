import { credentialRenewal, type CredentialPlatform, type RestPlatform } from '@patch/client';
import { loadCredential, saveCredential } from './credential.js';
import { devicePublicKey, signWithDeviceKey } from './deviceKey.js';

const renewal = credentialRenewal({
  loadCredential,
  saveCredential,
  devicePublicKey,
  sign: signWithDeviceKey,
});

/** Announced on `window` when the server has refused this surface for good; the shell drops the credential and shows sign-in. */
export const CREDENTIAL_REJECTED_EVENT = 'patch:credential-rejected';

export const webCredentialPlatform: CredentialPlatform = {
  load: loadCredential,
  renew: renewal.renew,
  ensureDeviceKey: renewal.ensureDeviceKey,
  sign: signWithDeviceKey,
  refused: (reason) =>
    window.dispatchEvent(new CustomEvent(CREDENTIAL_REJECTED_EVENT, { detail: reason })),
};

export const webRestPlatform: RestPlatform = {
  surfaceKind: 'web',
  async multipart(fields, parts) {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.append(name, value);
    for (const part of parts) {
      if (!(part.source instanceof Blob)) throw new Error(`${part.name}: a page uploads a Blob`);
      form.append(part.field, part.source, part.name);
    }
    return { body: form, headers: {} };
  },
  streamFetch: (input, init) => fetch(input, init),
  reportsUploads: () => true,
};
