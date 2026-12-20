import { FakeSocket } from '@patch/client/testing';
import { WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { saveCredential } from '../../lib/credential.js';

const b64url = (value: object): string =>
  btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

/** The credential a signed-in test surface holds. */
export const TEST_CREDENTIAL = `${b64url({ alg: 'EdDSA' })}.${b64url({ surface_id: 'web-1' })}.sig`;

/** Put the fake socket in place of the browser's and sign this surface in, so a connection dials. */
export function installSocket(): typeof FakeSocket {
  FakeSocket.install();
  saveCredential(TEST_CREDENTIAL);
  return FakeSocket;
}

/** The protocol a current server states in `auth.ok`; a greeting without one is read as an older server. */
export const TEST_PROTOCOL = WIRE_PROTOCOL_VERSION;
