// The local administrator's secret (spec/10 § Local credentials).
//
// Something running on the server's own machine — a scheduled check, an agent
// driving the web app headlessly — needs a surface credential without anyone
// approving it from another device. The proof asked of them is what the server
// itself needs to sign for the account: opening the sealed store, which takes
// the data folder and this user's key store. The routes that ask for it are the
// `'local'` ones in caller/routes.ts: making the account, pairing its first
// app, recovery when no app is left, and issuing such a credential.

import { randomBytes } from 'node:crypto';
import type { SealedStore } from './sealed-store.js';
import { LOCAL_ADMIN_TOKEN, openServerSecrets } from './server-secrets.js';

export const LOCAL_ADMIN_HEADER = 'x-patch-local-admin';

const newToken = (): string => randomBytes(32).toString('hex');

/** The server's local-admin secret, made the first time it is asked for. */
export function localAdminToken(secrets: SealedStore): string {
  return secrets.getOrCreate(LOCAL_ADMIN_TOKEN, newToken);
}

/** Make the secret anew, so one read earlier opens nothing. */
export const replaceLocalAdminToken = (secrets: SealedStore): void =>
  secrets.set(LOCAL_ADMIN_TOKEN, newToken());

/**
 * The secret of the server on `dataDir`, for another process of the same user
 * on its machine. Throws when the sealed store will not open or the server has
 * not made the secret yet.
 */
export function readLocalAdminToken(dataDir: string): string {
  const token = openServerSecrets(dataDir).get(LOCAL_ADMIN_TOKEN);
  if (token === undefined) {
    throw new Error(`the server on ${dataDir} has made no local-admin secret yet; start it first`);
  }
  return token;
}

/** Whether a surface id is a local credential's (`localSurfaceId`). */
export function isLocalSurfaceId(surfaceId: string): boolean {
  return surfaceId.startsWith('local-');
}

/** A stable surface id per label, so re-issuing renews one device instead of adding another. */
export function localSurfaceId(label: string): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug) throw new Error('label has no letters or digits');
  return `local-${slug}`;
}
