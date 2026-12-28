// The local administrator's secret (spec/10 § Local credentials).
//
// Something running on the server's own machine — a scheduled check, an agent
// driving the web app headlessly — needs a surface credential without anyone
// approving it from another device. The proof asked of them is what the server
// itself needs to sign for the account: opening the sealed store, which takes
// the data folder and this user's key store. The server asks for the secret on
// three routes: `POST /api/auth/local/credential`; `POST /api/auth/account`, so
// only the person who installed a server can make its account; and
// `POST /api/auth/local/recover`, for that person when no app is left to them.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { SealedStore } from './sealed-store.js';
import { LOCAL_ADMIN_TOKEN, openServerSecrets } from './server-secrets.js';

export const LOCAL_ADMIN_HEADER = 'x-patch-local-admin';

/** The server's local-admin secret, made the first time it is asked for. */
export function localAdminToken(secrets: SealedStore): string {
  return secrets.getOrCreate(LOCAL_ADMIN_TOKEN, () => randomBytes(32).toString('hex'));
}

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

/** Constant-time check of a presented secret against the server's own. */
export function localAdminTokenMatches(expected: string, presented: unknown): boolean {
  if (typeof presented !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(presented);
  return a.length === b.length && timingSafeEqual(a, b);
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
