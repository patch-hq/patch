#!/usr/bin/env node
// The two steps of the update proof (.github/workflows/update-proof.yml) that
// need the server's API rather than a shell.
//
//   update-proof.mjs seed   <home> <server-url> <host-installer> <seed-file>
//   update-proof.mjs verify <home> <server-url> <seed-file>
//
// seed    Joins the previous release's real host to its server the way a person
//         does (a local credential, a pairing code, the host's own installer),
//         then creates a chat on a model endpoint (which needs no provider
//         account), so the database holds rows the previous schema wrote.
// verify  After the update: every account database is at exactly the schema the
//         new build declares, and the chat and its first message read back.
//
// Run from a directory that is not the release. NO FALLBACK: any answer other
// than the expected one stops with what the server said.

import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const WAIT_MS = 90_000;
const PROMPT = 'update proof';
const ENDPOINT = 'update-proof';

async function api(url, path, { method = 'GET', headers = {}, body } = {}) {
  const res = await fetch(url + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} answered ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

/**
 * The server's local-admin secret. A server updated from a release that kept it in plain still
 * has the file; a fresh install has only the sealed copy, which its own release prints.
 */
function localAdminSecret(home) {
  const plain = join(home, 'data', 'local-admin.token');
  if (existsSync(plain)) return readFileSync(plain, 'utf8').trim();
  return execFileSync(join(home, 'current', 'patch-server'), ['local-secret'], {
    env: { ...process.env, PATCH_SERVER_HOME: home },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}

const localAdmin = (home) => ({ 'x-patch-local-admin': localAdminSecret(home) });

/** A credential for the account; the account itself is made first, as a first sign-in makes it. */
async function signIn(home, url, { createAccount = false } = {}) {
  const headers = localAdmin(home);
  const { credential } = createAccount
    ? await api(url, '/api/auth/account', {
        method: 'POST',
        headers,
        body: {
          clientType: 'surface-web',
          deviceId: 'update-proof',
          devicePublicKey: generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x,
        },
      })
    : await api(url, '/api/auth/local/credential', {
        method: 'POST',
        headers,
        body: { label: 'update-proof' },
      });
  return { authorization: `Bearer ${credential}` };
}

/** The schema version of each account database under the server's data folder. */
function databaseVersions(home) {
  const accounts = join(home, 'data', 'accounts');
  const found = {};
  for (const folder of existsSync(accounts) ? readdirSync(accounts) : []) {
    const file = join(accounts, folder, 'patch.db');
    if (!existsSync(file)) continue;
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      found[folder] = Number(db.prepare('PRAGMA user_version').get().user_version);
    } finally {
      db.close();
    }
  }
  return found;
}

async function declaredVersion(home) {
  const { SCHEMA } = await import(
    pathToFileURL(join(home, 'current', 'server', 'dist', 'db', 'schema.js')).href
  );
  return SCHEMA.migrations.at(-1)?.version ?? SCHEMA.baselineVersion;
}

/** Waits for a fact the API reports; a sleep never stands in for one. */
async function until(what, read) {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const got = await read();
    if (got) return got;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const firstMessage = async (url, auth, chatId) =>
  (await api(url, `/api/chats/${chatId}/history`, { headers: auth })).events.find(
    (e) => e.type === 'chat.message' && e.role === 'user' && e.content === PROMPT,
  );

async function seed(home, url, hostInstaller, seedFile) {
  const auth = await signIn(home, url, { createAccount: true });
  const { nonce } = await api(url, '/api/auth/daemon/pair/start', {
    method: 'POST',
    headers: auth,
  });
  execFileSync(
    hostInstaller,
    ['--server', url, '--host-name', 'update-proof', '--non-interactive'],
    // The installer takes the code from the environment only: a command line is readable by others.
    { stdio: 'inherit', env: { ...process.env, PATCH_PAIRING_CODE: nonce } },
  );
  const host = await until('the host to come online', async () =>
    (await api(url, '/api/hosts', { headers: auth })).hosts.find((h) => h.online),
  );

  // A chat on a model endpoint needs no provider account. Nothing listens at the
  // endpoint, so its turn fails here on the runner and nothing is called or paid for.
  const { version } = await api(url, '/api/settings/shared', {
    method: 'PATCH',
    headers: auth,
    body: {
      modelEndpoints: [
        {
          id: ENDPOINT,
          label: 'Update proof',
          api: 'anthropic',
          baseUrl: 'http://127.0.0.1:9',
          models: ['none'],
        },
      ],
    },
  });
  await until('the host to apply the endpoint', async () => {
    const { hosts } = await api(url, '/api/settings/shared', { headers: auth });
    return (hosts.find((h) => h.hostId === host.hostId)?.appliedVersion ?? -1) >= version;
  });

  const { chatId } = await api(url, '/api/chats', {
    method: 'POST',
    headers: auth,
    body: {
      hostId: host.hostId,
      folder: homedir(),
      prompt: PROMPT,
      localId: 'update-proof',
      model: `claude/endpoint/${ENDPOINT}/none`,
    },
  });
  await until('the first message to be recorded', () => firstMessage(url, auth, chatId));
  writeFileSync(seedFile, JSON.stringify({ chatId }));
  console.log(`seeded chat ${chatId}; databases at schema`, databaseVersions(home));
}

async function verify(home, url, seedFile) {
  const { chatId } = JSON.parse(readFileSync(seedFile, 'utf8'));
  const declared = await declaredVersion(home);
  const versions = databaseVersions(home);
  const behind = Object.entries(versions).filter(([, v]) => v !== declared);
  if (Object.keys(versions).length === 0)
    throw new Error(`no account database under ${home}/data/accounts`);
  if (behind.length) {
    throw new Error(
      `the new build declares schema ${declared}; ${behind.map(([f, v]) => `${f} is at ${v}`).join(', ')}`,
    );
  }
  const auth = await signIn(home, url);
  const { chats } = await api(url, '/api/chats', { headers: auth });
  if (!chats.some((c) => c.chatId === chatId))
    throw new Error(`chat ${chatId} written before the update is no longer listed`);
  if (!(await firstMessage(url, auth, chatId)))
    throw new Error(`chat ${chatId} is listed but its first message no longer reads back`);
  console.log(
    `every database is at schema ${declared}; chat ${chatId} and its first message read back`,
  );
}

const [cmd, home, url, ...rest] = process.argv.slice(2);
try {
  if (cmd === 'seed') await seed(home, url, rest[0], rest[1]);
  else if (cmd === 'verify') await verify(home, url, rest[0]);
  else throw new Error(`unknown step ${cmd}`);
} catch (err) {
  console.error(`update-proof ${cmd}: FAIL — ${err.message}`);
  process.exit(1);
}
