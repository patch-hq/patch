// Surface credentials as a server issues them: signed by the account's key, whose public half is
// the account's id. One key per name, for the length of a test file.

import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

const keys = new Map<string, { publicKey: KeyObject; privateKey: KeyObject }>();
const keyOf = (name: string) => {
  const key = keys.get(name) ?? generateKeyPairSync('ed25519');
  keys.set(name, key);
  return key;
};

/** The account id of the test account `name`. */
export const accountId = (name: string): string =>
  keyOf(name).publicKey.export({ format: 'jwk' }).x!;

/** A credential for the account `name`, signed by `signer`'s key. */
export function credentialFor(name: string, signer = name): string {
  const part = (v: object): string => Buffer.from(JSON.stringify(v)).toString('base64url');
  const claims = {
    sub: accountId(name),
    surface_id: `s-${name}`,
    surface_kind: 'mobile',
    label: '',
  };
  const body = `${part({ alg: 'EdDSA' })}.${part(claims)}`;
  return `${body}.${sign(null, Buffer.from(body), keyOf(signer).privateKey).toString('base64url')}`;
}
