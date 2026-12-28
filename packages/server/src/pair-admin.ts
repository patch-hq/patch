// The server administrator's way to pair a first device (spec/11 § Pairing the
// first device): ask the RUNNING server, over its loopback address, for a
// pairing code. The first call also makes the account, so a freshly installed
// server needs no other tool.
//
// The administrator is a surface like any other: it holds a credential of its
// own in `<data>/admin.credential` and uses it to open each pairing window. It
// gets that credential by making the account, or, where the account is already
// made, as a local credential (spec/10 § Local credentials). Both take the data
// folder's local-admin secret, which is what shows this is the server's own
// machine.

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

const CREDENTIAL_FILE = 'admin.credential';
const LABEL = 'server-admin';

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

/** The account's credential for this administrator, where it did not make the account or holds one that may not pair. */
async function localCredential(baseUrl: string, secret: Record<string, string>): Promise<string> {
  const issued = await call<{ credential?: string; error?: string }>(
    baseUrl,
    '/api/auth/local/credential',
    { label: LABEL },
    secret,
  );
  if (issued.status !== 200 || !issued.json.credential) {
    throw new Error(
      `the server gave its administrator no credential: ${issued.status} ${JSON.stringify(issued.json)}`,
    );
  }
  return issued.json.credential;
}

export async function pairNewSurface(opts: PairAdminOptions): Promise<PairAdminResult> {
  const file = join(opts.dataDir, CREDENTIAL_FILE);
  const secret = () => ({ [LOCAL_ADMIN_HEADER]: readLocalAdminToken(opts.dataDir) });
  const keep = (jwt: string): string => {
    writeFileSync(file, jwt, { mode: 0o600 });
    chmodSync(file, 0o600);
    return jwt;
  };
  const start = (jwt: string) =>
    call<{ nonce?: string; expiresAt?: number; uri?: string; error?: string }>(
      opts.baseUrl,
      '/api/auth/pair/start',
      {},
      { authorization: `Bearer ${jwt}` },
    );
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
        clientType: 'surface-web',
        // The server's own admin: one per data folder, named by its key.
        deviceId: `server-admin:${kp.publicKey}`,
        devicePublicKey: kp.publicKey,
        label: LABEL,
      },
      secret(),
    );
    if (made.status === 409) {
      // The account was made another way (`patch auth bootstrap`).
      credential = keep(await localCredential(opts.baseUrl, secret()));
    } else if (made.status !== 200 || !made.json.credential) {
      throw new Error(`making the account failed: ${made.status} ${JSON.stringify(made.json)}`);
    } else {
      // Written before anything else is asked of the server, so a failure after
      // this point can be repeated without a second account being refused.
      credential = keep(made.json.credential);
      createdAccount = true;
    }
  }
  let started = await start(credential);
  if (started.status === 403) {
    // Kept by a release that signed the administrator in as a CLI, which may not pair.
    started = await start(keep(await localCredential(opts.baseUrl, secret())));
  }
  if (started.status === 401) {
    throw new Error(
      `The credential in ${file} is no longer accepted by the server (revoked, or from another server). Delete it and pair from a device that is already linked.`,
    );
  }
  if (started.status !== 200 || !started.json.nonce || started.json.expiresAt === undefined) {
    throw new Error(
      `opening a pairing window failed: ${started.status} ${JSON.stringify(started.json)}`,
    );
  }
  const uri = opts.publicUrl
    ? encodePairingUri({ nonce: started.json.nonce, server: opts.publicUrl })
    : started.json.uri;
  if (!uri) {
    throw new Error(
      'This server has no address to put in a pairing code: set PATCH_PUBLIC_URL (or PATCH_RELAY_URL) in server.env, or pass --url.',
    );
  }
  return {
    uri,
    nonce: started.json.nonce,
    expiresAt: started.json.expiresAt,
    createdAccount,
  };
}
