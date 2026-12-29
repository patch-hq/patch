// The server administrator's way to pair a first device (spec/11 § Pairing the
// first device): ask the RUNNING server, over its loopback address, for a
// pairing code. The first call also makes the account, so a freshly installed
// server needs no other tool.
//
// The administrator keeps nothing: each run is given a local credential
// (spec/10 § Local credentials) for the data folder's local-admin secret, which
// is what shows this is the server's own machine.

import { rmSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { generateUserKeypair } from '@patch/auth';
import { encodePairingUri } from '@patch/wire';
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

/** How many devices and computers recovery took off the account. */
interface Recovered {
  signedOut: number;
  hostsRemoved: number;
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

/** Makes the account, unless there is one. Its first sign-in is ended: the administrator uses a local credential. */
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
  const issue = () =>
    call<{ credential?: string }>(
      opts.baseUrl,
      '/api/auth/local/credential',
      { label: LABEL },
      secret,
    );
  let issued = await issue();
  const createdAccount = issued.status === 409 && (await makeAccount(opts.baseUrl, secret));
  if (createdAccount) issued = await issue();
  if (!issued.json.credential) {
    throw new Error(
      `the server gave its administrator no credential: ${issued.status} ${JSON.stringify(issued.json)}. ${NO_APP_LEFT}`,
    );
  }
  const started = await call<Opened>(
    opts.baseUrl,
    '/api/auth/pair/start',
    {},
    { authorization: `Bearer ${issued.json.credential}` },
  );
  if (started.json.error === 'needs_app') {
    throw new Error(`${started.json.message} ${NO_APP_LEFT}`);
  }
  return { ...codeFrom(started, opts.publicUrl), createdAccount };
}

/** Takes every device and computer off the account, then opens a pairing window: for a person who can use none of their apps. */
export async function recoverPairing(opts: PairAdminOptions): Promise<PairAdminResult & Recovered> {
  const started = await call<Opened & Recovered>(
    opts.baseUrl,
    '/api/auth/local/recover',
    {},
    { [LOCAL_ADMIN_HEADER]: readLocalAdminToken(opts.dataDir) },
  );
  return {
    ...codeFrom(started, opts.publicUrl),
    createdAccount: false,
    signedOut: started.json.signedOut,
    hostsRemoved: started.json.hostsRemoved,
  };
}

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
