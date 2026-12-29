// The server administrator's way to pair a first device (spec/11 § Pairing the
// first device): ask the RUNNING server, over its loopback address, for a
// pairing code. The first call also makes the account, so a freshly installed
// server needs no other tool.
//
// The administrator keeps nothing: each run shows the server its local-admin
// secret (spec/10 § Local credentials).

import { rmSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { generateUserKeypair } from '@patch/auth';
import { encodePairingUri } from '@patch/wire';
import { askAdministrator, type AdministratorsFolder } from './administrator.js';
import type { LeftByRecovery } from './left-by-recovery.js';
import { LOCAL_ADMIN_HEADER, readLocalAdminToken } from './local-admin.js';

export interface PairAdminOptions {
  /**
   * The running server, as this host reaches it (`http://127.0.0.1:3970`), or
   * `unix:/run/patch/server.sock` for a server listening on a Unix socket.
   */
  baseUrl: string;
  dataDir: string;
  /**
   * Where the new device will reach the server (`https://patch.example.com`).
   * Absent, the server says how itself — its relay, if it has one.
   */
  publicUrl?: string;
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

const NO_APP_LEFT =
  'If you have no app left to use, run this again with --recover: it takes every device and computer off the account, then pairs one app.';

async function call<T>(
  baseUrl: string,
  path: string,
  body: unknown,
  auth: Record<string, string>,
): Promise<{ status: number; json: T }> {
  const headers = { 'content-type': 'application/json', ...auth };
  if (baseUrl.startsWith('unix:')) {
    const socketPath = baseUrl.slice('unix:'.length);
    return new Promise((resolve, reject) => {
      const req = request({ socketPath, path, method: 'POST', headers }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (text += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode ?? 0, json: JSON.parse(text) as T });
          } catch (err) {
            reject(err);
          }
        });
      });
      req.on('error', reject);
      req.end(JSON.stringify(body));
    });
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as T };
}

/** Makes the account, unless there is one. Its first sign-in is ended: the administrator keeps none. */
async function makeAccount(baseUrl: string, secret: Record<string, string>): Promise<boolean> {
  const { publicKey } = generateUserKeypair();
  const made = await call<{ credential?: string; surfaceId?: string }>(
    baseUrl,
    '/api/auth/account',
    {
      clientType: 'surface-cli',
      deviceId: `${LABEL}:${publicKey}`,
      devicePublicKey: publicKey,
      label: LABEL,
    },
    secret,
  );
  if (made.status === 409) return false;
  if (made.status !== 200) {
    throw new Error(`making the account failed: ${made.status} ${JSON.stringify(made.json)}`);
  }
  const ended = await call<unknown>(
    baseUrl,
    '/api/auth/revoke',
    { id: made.json.surfaceId },
    { authorization: `Bearer ${made.json.credential}` },
  );
  if (ended.status !== 200) {
    throw new Error(
      `ending its first sign-in failed: ${ended.status} ${JSON.stringify(ended.json)}`,
    );
  }
  return true;
}

export async function pairNewSurface(opts: PairAdminOptions): Promise<PairAdminResult> {
  // Where earlier releases kept the administrator's credential.
  rmSync(join(opts.dataDir, 'admin.credential'), { force: true });
  const secret = { [LOCAL_ADMIN_HEADER]: readLocalAdminToken(opts.dataDir) };
  const open = () => call<Opened>(opts.baseUrl, '/api/auth/local/pair', {}, secret);
  let started = await open();
  const createdAccount = started.status === 409 && (await makeAccount(opts.baseUrl, secret));
  if (createdAccount) started = await open();
  if (started.json.error === 'needs_app') {
    throw new Error(`${started.json.message} ${NO_APP_LEFT}`);
  }
  return { ...codeFrom(started, opts.publicUrl), createdAccount };
}

/**
 * Takes every device and computer off the account, then opens a pairing window: for a person who can use
 * none of their apps. The machine's administrator vouches for it, which the server's own user cannot.
 */
export async function recoverPairing(
  opts: PairAdminOptions & { administrator?: AdministratorsFolder },
): Promise<PairAdminResult & Recovered> {
  const started = await call<Opened & Recovered>(
    opts.baseUrl,
    '/api/auth/local/recover',
    { code: askAdministrator(opts.administrator) },
    { [LOCAL_ADMIN_HEADER]: readLocalAdminToken(opts.dataDir) },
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
