// The server administrator's way to pair a first device (spec/11 § Pairing the
// first device): ask the RUNNING server, over its local socket, for a
// pairing code. The first call also makes the account, so a freshly installed
// server needs no other tool.
//
// The administrator keeps nothing: each run shows the server its local-admin
// secret (spec/10 § Local credentials).

import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { generateUserKeypair } from '@patch/auth';
import { encodePairingUri } from '@patch/wire';
import { askLocalServer } from '@patch/wire/local-server';
import { askAdministrator, type AdministratorsFolder } from './administrator.js';
import type { LeftByRecovery } from './left-by-recovery.js';
import { LOCAL_ADMIN_HEADER, readLocalAdminToken } from './local-admin.js';

export interface PairAdminOptions {
  /** The running server's data folder, where its local socket is. */
  dataDir: string;
  /**
   * Where the new device will reach the server (`https://patch.example.com`).
   * Absent, the server says how itself — its relay, if it has one.
   */
  publicUrl?: string;
  administrator?: AdministratorsFolder;
}

export interface PairAdminResult {
  /** The `patch-pair://` code to show as a QR. */
  uri: string;
  nonce: string;
  expiresAt: number;
  /** True when this call made the account (the first run on a fresh server). */
  createdAccount: boolean;
}

/** How many devices and computers recovery took off the account, and what it left there. */
export interface Recovered {
  signedOut: number;
  hostsRemoved: number;
  left: LeftByRecovery;
}

interface Opened {
  nonce?: string;
  expiresAt?: number;
  uri?: string;
  error?: string;
  message?: string;
}

const LABEL = 'server-admin';

/** Makes the account, unless there is one. Its first sign-in is ended: the administrator keeps none. */
async function makeAccount(dataDir: string, headers: Record<string, string>): Promise<boolean> {
  const { publicKey } = generateUserKeypair();
  const made = await askLocalServer<{ credential?: string; surfaceId?: string }>(
    dataDir,
    '/api/auth/account',
    {
      body: {
        clientType: 'surface-cli',
        deviceId: `${LABEL}:${publicKey}`,
        devicePublicKey: publicKey,
        label: LABEL,
      },
      headers,
    },
  );
  if (made.status === 409) return false;
  if (made.status !== 200) {
    throw new Error(`making the account failed: ${made.status} ${JSON.stringify(made.json)}`);
  }
  const ended = await askLocalServer<unknown>(dataDir, '/api/auth/revoke', {
    body: { id: made.json.surfaceId },
    headers: { authorization: `Bearer ${made.json.credential}` },
  });
  if (ended.status !== 200) {
    throw new Error(
      `ending its first sign-in failed: ${ended.status} ${JSON.stringify(ended.json)}`,
    );
  }
  return true;
}

/** Pairs an app. The account's first takes only the local secret; for any other the machine's administrator vouches. */
export async function pairNewSurface(opts: PairAdminOptions): Promise<PairAdminResult> {
  // Where earlier releases kept the administrator's credential.
  rmSync(join(opts.dataDir, 'admin.credential'), { force: true });
  const headers = { [LOCAL_ADMIN_HEADER]: readLocalAdminToken(opts.dataDir) };
  const open = (body: { code?: string } = {}) =>
    askLocalServer<Opened>(opts.dataDir, '/api/auth/local/pair', { body, headers });
  let started = await open();
  const createdAccount = started.status === 409 && (await makeAccount(opts.dataDir, headers));
  if (createdAccount) started = await open();
  if (started.json.error === 'needs_administrator') {
    started = await open({ code: askAdministrator(opts.administrator) });
  }
  return { ...codeFrom(started, opts.publicUrl), createdAccount };
}

/**
 * Takes every device and computer off the account, then opens a pairing window: for a person whose
 * account may be in someone else's hands. The machine's administrator vouches for it, which the server's own user cannot.
 */
export async function recoverPairing(opts: PairAdminOptions): Promise<PairAdminResult & Recovered> {
  const started = await askLocalServer<Opened & Recovered>(
    opts.dataDir,
    '/api/auth/local/recover',
    {
      body: { code: askAdministrator(opts.administrator) },
      headers: { [LOCAL_ADMIN_HEADER]: readLocalAdminToken(opts.dataDir) },
    },
  );
  return {
    ...codeFrom(started, opts.publicUrl),
    createdAccount: false,
    signedOut: started.json.signedOut,
    hostsRemoved: started.json.hostsRemoved,
    left: started.json.left,
  };
}

/** What recovery left, for the terminal. Whoever held the account chose the names, so each is quoted and escaped. */
export function leftToReview(left: LeftByRecovery): string {
  const kinds = Object.entries(left).filter(([, names]) => names.length > 0);
  if (kinds.length === 0) return '';
  const lines = kinds.map(([kind, names]) => `  ${kind}: ${names.map(quoted).join(', ')}`);
  return `These stay, and run on or are used by any computer you add. Whoever had the account may have set them up, so remove any you do not know before adding one:\n${lines.join('\n')}\n`;
}

const quoted = (name: string): string =>
  JSON.stringify(name).replace(/\p{C}/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

/** The code to show for a window the server opened. */
function codeFrom(
  { status, json }: { status: number; json: Opened },
  publicUrl: string | undefined,
): Pick<PairAdminResult, 'uri' | 'nonce' | 'expiresAt'> {
  if (status !== 200 || !json.nonce || json.expiresAt === undefined) {
    throw new Error(`opening a pairing window failed: ${status} ${JSON.stringify(json)}`);
  }
  const uri = publicUrl ? encodePairingUri({ nonce: json.nonce, server: publicUrl }) : json.uri;
  if (!uri) {
    throw new Error(
      'This server has no address to put in a pairing code: set PATCH_PUBLIC_URL (or PATCH_RELAY_URL) in server.env, or pass --url.',
    );
  }
  return { uri, nonce: json.nonce, expiresAt: json.expiresAt };
}
