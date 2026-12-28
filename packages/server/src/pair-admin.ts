// The server administrator's way to pair a first device (spec/11 § Pairing the
// first device): ask the RUNNING server, over its loopback address, for a
// pairing code. The first call also makes the account, so a freshly installed
// server needs no other tool.
//
// The administrator is a surface like any other: it holds a credential of its
// own in `<data>/admin.credential`, minted when it made the account, and uses it
// to open each pairing window. Making the account takes the data folder's
// local-admin secret, which is what shows this is the server's own machine.

import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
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

interface Opened {
  nonce?: string;
  expiresAt?: number;
  uri?: string;
  error?: string;
  message?: string;
}

const CREDENTIAL_FILE = 'admin.credential';

const NO_APP_LEFT =
  'If you have no app left to use, run this again with --recover: it signs every app out, then pairs one.';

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

export async function pairNewSurface(opts: PairAdminOptions): Promise<PairAdminResult> {
  const file = join(opts.dataDir, CREDENTIAL_FILE);
  let credential: string;
  let createdAccount = false;
  if (existsSync(file)) {
    credential = readFileSync(file, 'utf8').trim();
  } else {
    const kp = generateUserKeypair();
    const made = await call<{ credential?: string; error?: string }>(
      opts.baseUrl,
      '/api/auth/account',
      {
        clientType: 'surface-cli',
        // The server's own admin: one per data folder, named by its key.
        deviceId: `server-admin:${kp.publicKey}`,
        devicePublicKey: kp.publicKey,
        label: 'server-admin',
      },
      { [LOCAL_ADMIN_HEADER]: readLocalAdminToken(opts.dataDir) },
    );
    if (made.status === 409) {
      throw new Error(
        'This server already has an owner, and it is not this host. Pair a new device from one that is already linked (Settings → Devices → Link a device). ' +
          NO_APP_LEFT,
      );
    }
    if (made.status !== 200 || !made.json.credential) {
      throw new Error(`making the account failed: ${made.status} ${JSON.stringify(made.json)}`);
    }
    credential = made.json.credential;
    // Written before anything else is asked of the server, so a failure after
    // this point can be repeated without a second account being refused.
    writeFileSync(file, credential, { mode: 0o600 });
    chmodSync(file, 0o600);
    createdAccount = true;
  }
  const started = await call<Opened>(
    opts.baseUrl,
    '/api/auth/pair/start',
    {},
    { authorization: `Bearer ${credential}` },
  );
  if (started.status === 401) {
    throw new Error(
      `The credential in ${file} is no longer accepted by the server (revoked, or from another server). Delete it and pair from a device that is already linked. ${NO_APP_LEFT}`,
    );
  }
  if (started.json.error === 'needs_app') {
    throw new Error(`${started.json.message} ${NO_APP_LEFT}`);
  }
  return { ...codeFrom(started, opts.publicUrl), createdAccount };
}

/** Signs every app out, then opens a pairing window for one: for a person who can use none of them. */
export async function recoverPairing(
  opts: PairAdminOptions,
): Promise<PairAdminResult & { signedOut: number }> {
  const started = await call<Opened & { signedOut: number }>(
    opts.baseUrl,
    '/api/auth/local/recover',
    {},
    { [LOCAL_ADMIN_HEADER]: readLocalAdminToken(opts.dataDir) },
  );
  return {
    ...codeFrom(started, opts.publicUrl),
    createdAccount: false,
    signedOut: started.json.signedOut,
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
