// The server administrator's way to pair a first device (spec/11 § Pairing the
// first device): ask the RUNNING server, over its loopback address, for a
// pairing code. The first call also makes the account, so a freshly installed
// server needs no other tool.
//
// The administrator is a surface like any other, and keeps nothing: each run is
// given a local credential (spec/10 § Local credentials) for the data folder's
// local-admin secret, which is what shows this is the server's own machine.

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

export async function pairNewSurface(opts: PairAdminOptions): Promise<PairAdminResult> {
  // Where earlier releases kept the administrator's credential.
  rmSync(join(opts.dataDir, 'admin.credential'), { force: true });
  const secret = { [LOCAL_ADMIN_HEADER]: readLocalAdminToken(opts.dataDir) };
  type Issued = { credential?: string };
  const local = await call<Issued>(
    opts.baseUrl,
    '/api/auth/local/credential',
    { label: LABEL },
    secret,
  );
  let credential = local.json.credential;
  let createdAccount = false;
  if (local.status === 409) {
    const { publicKey } = generateUserKeypair();
    const made = await call<Issued>(
      opts.baseUrl,
      '/api/auth/account',
      {
        clientType: 'surface-web',
        deviceId: `server-admin:${publicKey}`,
        devicePublicKey: publicKey,
        label: LABEL,
      },
      secret,
    );
    credential = made.json.credential;
    createdAccount = made.status === 200;
  }
  if (!credential) {
    throw new Error(
      `the server gave its administrator no credential: ${local.status} ${JSON.stringify(local.json)}`,
    );
  }
  const started = await call<{ nonce?: string; expiresAt?: number; uri?: string }>(
    opts.baseUrl,
    '/api/auth/pair/start',
    {},
    { authorization: `Bearer ${credential}` },
  );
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
