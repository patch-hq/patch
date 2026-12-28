#!/usr/bin/env node
// Can the server be taken back by hand after this release? One data folder, three turns:
//   1. the old server (origin/main) fills it;
//   2. the new server (the commit under test) opens it, restarts twice, and writes to it;
//      A real new host runs against it and writes chats holding messages from another chat, a
//      Pad, a view and an MCP app;
//   3. the old server starts on it again: everything must work and those chats must load. The old
//      host, on the new host's own state folder, then carries each of them on. A job
//      the new server restricted must NOT load (the old server cannot restrict it), and stays on disk;
//   4. the new server starts once more and has that job back, still restricted.
//
//   way-back-proof.mjs <old-tree> <new-tree> <work-dir>
//
// Both trees are built checkouts. The key store is the machine's own (systemd-creds on Linux), or
// the folder PATCH_KEY_DIR names, which keeps a run on a person's computer out of its keychain. NO FALLBACK: every miss is listed and the run fails.

import { spawn } from 'node:child_process';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { join, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';

const PORT = 3970;
const URL = `http://127.0.0.1:${PORT}`;
const ENDPOINT = 'way-back';
const ENDPOINT_KEY = 'sk-way-back-proof-not-a-real-key-7f3a';
const HOST_ID = 'way-back-host';

const [oldTree, newTree, work] = process.argv.slice(2).map((p) => resolve(p));
const userHome = join(work, 'home');
const data = join(userHome, 'data');
const hostHome = join(work, 'host');

let server;
let host;
const misses = [];
const expect = (ok, what) => {
  if (ok) console.log(`  ok    ${what}`);
  else {
    console.log(`  MISS  ${what}`);
    misses.push(what);
  }
};

const load = (tree, file) => import(pathToFileURL(join(tree, file)).href);

/** Waits for a fact; a sleep never stands in for one. */
async function until(what, read, ms = 90_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const got = await read();
    if (got) return got;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function start(tree, name) {
  const logFile = join(work, `${name}.log`);
  const fd = openSync(logFile, 'a');
  const child = spawn(process.execPath, ['dist/index.js'], {
    cwd: join(tree, 'packages/server'),
    env: {
      PATH: process.env.PATH,
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
      HOME: userHome,
      // The made-up HOME holds no browser; the workflow says where it put one.
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      PATCH_DATA_DIR: data,
      ...(process.env.PATCH_KEY_DIR ? { PATCH_KEY_DIR: process.env.PATCH_KEY_DIR } : {}),
      // Nothing listens there. It is set so the server has a relay key to keep.
      PATCH_RELAY_URL: 'ws://127.0.0.1:9',
    },
    stdio: ['ignore', fd, fd],
  });
  closeSync(fd);
  server = { child, name, logFile };
  server.exited = new Promise((done) => child.once('exit', (code, signal) => done(signal ?? code)));
  const deadline = Date.now() + 90_000;
  for (;;) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`the ${name} server exited (${child.exitCode ?? child.signalCode}) on start`);
    }
    const up = await fetch(`${URL}/api/healthz`, { signal: AbortSignal.timeout(2000) }).then(
      (r) => r.ok,
      () => false,
    );
    if (up) return;
    if (Date.now() > deadline) throw new Error(`the ${name} server did not answer in 90s`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function stop() {
  const { child, name, exited } = server;
  if (child.exitCode !== null || child.signalCode !== null) {
    throw new Error(`the ${name} server died while in use (${child.exitCode ?? child.signalCode})`);
  }
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
  const how = await exited;
  clearTimeout(timer);
  if (how === 'SIGKILL') throw new Error(`the ${name} server did not stop within 30s`);
  server = undefined;
}

async function request(path, { method = 'GET', headers = {}, body, raw } = {}) {
  const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
  const res = await fetch(URL + path, {
    method,
    headers: {
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    body: payload,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  return { status: res.status, text };
}

async function api(path, opts = {}) {
  const { status, text } = await request(path, opts);
  if (status < 200 || status > 299) {
    throw new Error(`${opts.method ?? 'GET'} ${path} answered ${status}: ${text.slice(0, 400)}`);
  }
  return JSON.parse(text);
}

const localAdmin = () => ({
  'x-patch-local-admin': readFileSync(join(data, 'local-admin.token'), 'utf8').trim(),
});

const newPublicKey = () => generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x;

const sign = (secret, raw) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;

const deliver = (hook, secret) => {
  const raw = JSON.stringify({ proof: hook.address, at: process.hrtime.bigint().toString() });
  return request(`/api/webhooks/${hook.address}`, {
    method: 'POST',
    headers: { 'x-hub-signature-256': sign(secret, raw) },
    raw,
  });
};

async function makeHook(auth, name, extra = {}) {
  const { address, secret } = await api('/api/addresses', {
    method: 'POST',
    headers: auth,
    body: { name, preset: 'github' },
  });
  const job = await api('/api/jobs', {
    method: 'POST',
    headers: auth,
    body: {
      name,
      trigger: { type: 'webhook', address: address.id },
      action: { type: 'spawn', hostId: HOST_ID, folder: '/tmp', prompt: 'way-back proof' },
      ...extra,
    },
  });
  return { address: address.id, secret, jobId: job.id };
}

/** `nonce` pairs a new host; without one it comes up as whatever `hostHome` already is. */
async function startHost(tree, name, nonce) {
  const logFile = join(work, `${name}-host.log`);
  const fd = openSync(logFile, 'a');
  // Its own process group, so what it starts stops with it.
  const child = spawn(process.execPath, ['dist/index.js'], {
    cwd: join(tree, 'packages/host'),
    detached: true,
    env: {
      PATH: process.env.PATH,
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
      HOME: userHome,
      PATCH_HOME: hostHome,
      PATCH_HOST_NAME: 'way-back-real',
      PATCH_SERVER_URL: URL,
      PATCH_SERVER_WS_URL: `ws://127.0.0.1:${PORT}/ws`,
      ...(nonce ? { PATCH_PAIR_NONCE: nonce } : {}),
      // Answers every turn itself: no provider, no account, nothing paid.
      SDK_BACKEND: 'mock', // mock-check:allow a data-format proof: a real turn would need an account and be paid
      VAD_BACKEND: 'mock', // mock-check:allow no audio is sent, and the voice model is not on the runner
    },
    stdio: ['ignore', fd, fd],
  });
  closeSync(fd);
  host = { child, name, logFile };
  host.exited = new Promise((done) => child.once('exit', done));
}

async function stopHost() {
  const { child, name, exited } = host;
  if (child.exitCode !== null || child.signalCode !== null) {
    throw new Error(`the ${name} host died while in use`);
  }
  process.kill(-child.pid, 'SIGTERM');
  const timer = setTimeout(() => process.kill(-child.pid, 'SIGKILL'), 30_000);
  await exited;
  clearTimeout(timer);
  host = undefined;
}

/** A surface's socket, made by `tree`'s own client, so frames are read as that release reads them. */
async function surface(tree, credential) {
  const { WireTestClient } = await load(tree, 'packages/wire/dist/test-client.js');
  const client = new WireTestClient({
    url: `ws://127.0.0.1:${PORT}/ws`,
    clientType: 'surface-web',
    auth: credential,
    deviceId: 'way-back',
    compat: true,
  });
  const errors = [];
  client.onError((e) => errors.push(e.message));
  let ready = false;
  client.on('auth.ok', () => (ready = true));
  await client.connect();
  await until('the surface to sign in on the socket', () => ready, 30_000);
  return { client, errors };
}

const history = async (auth, chatId) =>
  (await api(`/api/chats/${chatId}/history?limit=200`, { headers: auth })).events;

const messagesOf = (events) =>
  events
    .filter((e) => e.type === 'chat.message')
    .map(({ seq, role, content, from, panel }) => ({ seq, role, content, from, panel }));

/** A request on the host's control socket, as a chat's agent makes it. */
function control(token, path, body) {
  return new Promise((done, fail) => {
    const req = httpRequest(
      {
        socketPath: join(hostHome, 'host.sock'),
        path,
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        timeout: 30_000,
      },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () =>
          res.statusCode < 300
            ? done(text)
            : fail(new Error(`${path} on the host answered ${res.statusCode}: ${text}`)),
        );
      },
    );
    req.on('timeout', () => req.destroy(new Error(`${path} on the host did not answer`)));
    req.on('error', fail);
    req.end(JSON.stringify(body));
  });
}

/**
 * Two chats on a real new host, one holding a message from the other chat and one each from a Pad,
 * a view and an MCP app, each sent the way the product sends it.
 */
async function makeChats(auth, credential) {
  await api('/api/settings/shared', {
    method: 'PATCH',
    headers: auth,
    body: { experimentalViews: true, sensitiveActions: 'always' },
  });
  const { nonce } = await api('/api/auth/daemon/pair/start', { method: 'POST', headers: auth });
  await startHost(newTree, 'new', nonce);
  const { hostId } = await until('the new host to come online', async () =>
    (await api('/api/hosts', { headers: auth })).hosts.find((h) => h.online),
  );
  const folder = join(work, 'project');
  mkdirSync(folder, { recursive: true });
  const chats = [];
  for (const localId of ['way-back-sender', 'way-back-target']) {
    const { chatId } = await api('/api/chats', {
      method: 'POST',
      headers: auth,
      body: { hostId, folder, prompt: `${localId} first message`, localId },
    });
    await until(`the first message of ${localId}`, async () =>
      messagesOf(await history(auth, chatId)).some((m) => m.role === 'user'),
    );
    chats.push(chatId);
  }
  const [sender, target] = chats;

  const { chatToken } = await load(newTree, 'packages/host/dist/control/caller.js');
  const { chatTokenSecret } = await load(newTree, 'packages/host/dist/localKey.js');
  await control(chatToken(chatTokenSecret(hostHome), sender), '/internal/send-to', {
    chatId: target,
    message: 'waybackfromchat',
  });

  const app = await surface(newTree, credential);
  app.client.send({
    type: 'chat.input',
    chatId: target,
    message: 'waybackfromapp',
    localId: 'way-back-app',
    fromApp: { server: 'way-back', tool: 'proof' },
  });

  const view = await api('/api/views/agent', {
    method: 'POST',
    headers: auth,
    body: {
      op: 'set',
      chatId: target,
      title: 'way back',
      template: 'review-list',
      data: { items: [{ id: 'one', title: 'One' }] },
    },
  });
  await api(`/api/views/${view.id}/marks`, {
    method: 'POST',
    headers: auth,
    body: { itemId: 'one', verdict: 'yes' },
  });
  await api(`/api/views/${view.id}/send`, { method: 'POST', headers: auth });

  const pad = await api('/api/pads', {
    method: 'POST',
    headers: auth,
    body: { chatId: target, name: 'way back' },
  });
  await api(`${pad.frameUrl}api/changes`, {
    method: 'POST',
    body: {
      kind: 'delete',
      screen: pad.screens[0].id,
      target: { selector: 'body', label: 'the page' },
    },
  });
  await api(`/api/pads/${pad.id}/send`, { method: 'POST', headers: auth });

  // What makes this a proof: the new release really wrote the fields the old one does not have.
  let last;
  const events = await until(
    'the four messages to be recorded and the record to settle',
    async () => {
      const now = await history(auth, target);
      const has = (test) => now.some((e) => e.type === 'chat.message' && test(e));
      const all =
        has((e) => e.from?.chatId === sender) &&
        ['mcp_app', 'view', 'pad'].every((panel) => has((e) => e.panel === panel));
      const settled = all && isDeepStrictEqual(messagesOf(now), last);
      last = messagesOf(now);
      return settled && now;
    },
  );
  await app.client.close();
  const made = [
    { chatId: sender, events: await history(auth, sender) },
    { chatId: target, events },
  ];
  await stopHost();
  return { hostId, chats: made };
}

/** The old host takes over the new host's state folder, and each chat is sent a message and answers. */
async function continueChats(state) {
  const { auth, credential, hostId } = state;
  await startHost(oldTree, 'old');
  const running = () => {
    const { exitCode, signalCode } = host.child;
    if (exitCode !== null || signalCode !== null) {
      throw new Error(`the old host exited (${exitCode ?? signalCode}) on the new host's state`);
    }
  };
  await until('the old host to come online as the same computer', async () => {
    running();
    return (await api('/api/hosts', { headers: auth })).hosts.some(
      (h) => h.online && h.hostId === hostId,
    );
  });
  const app = await surface(oldTree, credential);
  const refusals = [];
  app.client.on('chat.error', (e) => refusals.push(`${e.chatId}: ${JSON.stringify(e.error)}`));
  for (const [n, { chatId, events }] of state.chats.entries()) {
    const word = `carried-on-${n}`;
    app.client.send({ type: 'chat.input', chatId, message: word, localId: word });
    let now = [];
    const answered = await until(
      `a reply in chat ${chatId}`,
      async () => {
        running();
        now = messagesOf(await history(auth, chatId));
        const sent = now.find((m) => m.role === 'user' && m.content === word);
        return (
          sent !== undefined &&
          now.some(
            (m) =>
              m.role === 'assistant' &&
              m.seq > sent.seq &&
              String(m.content).includes('[mock] echo:') &&
              String(m.content).includes(word),
          )
        );
      },
      60_000,
    ).catch((err) => {
      running();
      console.log(`        ${err.message}`);
      return false;
    });
    expect(
      answered,
      `chat ${chatId} continues on the old release: a message is sent and answered${answered ? '' : `; last messages ${JSON.stringify(now.slice(-3)).slice(0, 500)}`}`,
    );
    expect(
      messagesOf(events).every((m) => now.some((h) => isDeepStrictEqual(h, m))),
      `chat ${chatId} still holds what the new release wrote`,
    );
  }
  expect(refusals.length === 0, `no chat refuses the message ${refusals.join('; ').slice(0, 800)}`);
  expect(
    app.errors.length === 0,
    `every frame of the carried-on chats was readable ${app.errors.join('; ').slice(0, 800)}`,
  );
  await app.client.close();
  await stopHost();
}

/** Each chat the new release wrote, read as the old release's surfaces read it. */
async function checkChats(state) {
  const { auth, credential } = state;
  const { decodeCompat } = await load(oldTree, 'packages/wire/dist/index.js');
  const listed = await request('/api/chats', { headers: auth });
  const app = await surface(oldTree, credential);
  const pages = new Map();
  app.client.on('chat.history', (page) => pages.set(page.requestId, page));
  for (const { chatId, events } of state.chats) {
    const chat = `chat ${chatId}`;
    expect(listed.text.includes(chatId), `${chat} is listed`);
    const requestId = app.client.history(chatId, { after: -1, limit: 200 });
    const page = await until(`the history of ${chat}`, () => pages.get(requestId), 20_000).catch(
      () => undefined,
    );
    expect(page !== undefined, `${chat}: its history page reads over the socket`);
    for (const [how, got] of [
      ['REST', await history(auth, chatId)],
      ['socket', page?.entries ?? []],
    ]) {
      const have = messagesOf(got);
      const lost = messagesOf(events).filter((m) => !have.some((h) => isDeepStrictEqual(h, m)));
      expect(
        lost.length === 0,
        `${chat}: all ${messagesOf(events).length} messages come back over ${how}${lost.length ? `; lost ${JSON.stringify(lost).slice(0, 400)}` : ''}`,
      );
    }
    for (const entry of page?.entries ?? []) {
      let problem;
      try {
        const read = decodeCompat(JSON.stringify(entry));
        if (!read.ok) problem = `unknown type ${read.type}`;
      } catch (err) {
        problem = err.message;
      }
      if (problem) {
        expect(
          false,
          `${chat}: entry ${entry.seq} (${entry.type}) is readable: ${problem.slice(0, 500)}`,
        );
      }
    }
  }
  const [, target] = state.chats;
  for (const word of ['waybackfromchat', 'waybackfromapp']) {
    const found = await request(`/api/chats/search?q=${word}`, { headers: auth });
    expect(
      found.status === 200 && found.text.includes(target.chatId),
      `search finds the chat by "${word}" (answered ${found.status})`,
    );
  }
  expect(
    app.errors.length === 0,
    `every frame was readable ${app.errors.join('; ').slice(0, 800)}`,
  );
  await app.client.close();
}

const jobFile = (jobId) => {
  const file = filesUnder(data).find((p) => p.endsWith(join('jobs', `${jobId}.json`)));
  return file && readFileSync(file, 'utf8');
};

/** Everything a person would notice missing, asked of whichever server is running. */
async function checkAll(state, { old = false } = {}) {
  const { auth } = state;

  const me = await request('/api/auth/me', { headers: auth });
  expect(me.status === 200, `the device's credential still signs in (answered ${me.status})`);

  const fresh = await request('/api/auth/local/credential', {
    method: 'POST',
    headers: localAdmin(),
    body: { label: 'way-back-check' },
  });
  expect(fresh.status === 200, `a new sign-in can be made (answered ${fresh.status})`);

  const settings = await api('/api/settings/shared', { headers: auth });
  expect(!settings.problem, `stored secrets are readable (problem: ${settings.problem ?? 'none'})`);
  expect(
    settings.secrets.endpointKeys?.some(
      (k) => k.id === ENDPOINT && k.last4 === ENDPOINT_KEY.slice(-4),
    ),
    'the provider key is readable',
  );

  const { jobs } = await api('/api/jobs', { headers: auth });
  // The old release cannot restrict a run, so it must not load a job that asks for it.
  const skipped = (job) => old && job.restricted === true;
  for (const want of state.jobs) {
    if (skipped(want)) {
      expect(!jobs.some((j) => j.id === want.jobId), `job "${want.name}" is NOT loaded`);
      continue;
    }
    const got = jobs.find((j) => j.id === want.jobId);
    expect(got !== undefined, `job "${want.name}" is loaded`);
    if (got) expect(got.name === want.name, `job "${want.name}" has that name (is "${got.name}")`);
    if (got && want.restricted)
      expect(got.restricted === true, `job "${want.name}" is still restricted`);
  }

  for (const hook of state.jobs) {
    const good = await deliver(hook, hook.secret);
    const reached =
      good.status === 200 &&
      (JSON.parse(good.text).results ?? []).some((r) => r.jobId === hook.jobId);
    expect(
      good.status === 200 && reached === !skipped(hook),
      `webhook of "${hook.name}" takes a correctly signed request and ${skipped(hook) ? 'runs nothing' : 'reaches its job'} (answered ${good.status}: ${good.text.slice(0, 200)})`,
    );
    for (const [what, secret] of [
      ['a wrong signature', 'not-the-secret'],
      ...(hook.oldSecret ? [['the rotated-out secret', hook.oldSecret]] : []),
    ]) {
      const bad = await deliver(hook, secret);
      expect(
        bad.status === 401,
        `webhook of "${hook.name}" refuses ${what} (answered ${bad.status})`,
      );
    }
  }
}

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return filesUnder(path);
    return e.isFile() ? [path] : [];
  });
}

/** The secrets the old server keeps in plain files of their own, by path. */
function plainSecretFiles() {
  return new Map(
    filesUnder(data)
      .filter((p) => /(\.key|\.token|\.link-secret)$/.test(p))
      .map((p) => [relative(data, p), readFileSync(p, 'utf8')]),
  );
}

const accountPrivateKey = () =>
  JSON.parse(readFileSync(join(data, 'registry.json'), 'utf8')).account?.userPrivateKey;

function checkPlainCopies(before, state) {
  const now = plainSecretFiles();
  for (const [file, content] of before.files) {
    expect(now.get(file) === content, `plain copy data/${file} is still there, unchanged`);
  }
  expect(
    isDeepStrictEqual(accountPrivateKey(), before.accountKey),
    "registry.json still holds the account's userPrivateKey",
  );
  const all = filesUnder(data);
  for (const hook of state.jobs) {
    const file = all.find((p) => p.endsWith(join('addresses', `${hook.address}.json`)));
    const held = file && JSON.parse(readFileSync(file, 'utf8')).secret;
    expect(held === hook.secret, `the address file of "${hook.name}" still holds its secret`);
  }
}

async function main() {
  if (existsSync(userHome)) throw new Error(`${userHome} already exists; give an empty work dir`);
  mkdirSync(data, { recursive: true });

  console.log('1. the old server fills the folder');
  await start(oldTree, 'old-first');
  const { credential } = await api('/api/auth/account', {
    method: 'POST',
    headers: localAdmin(),
    body: { clientType: 'surface-web', deviceId: 'way-back', devicePublicKey: newPublicKey() },
  });
  const auth = { authorization: `Bearer ${credential}` };
  await api('/api/settings/shared', {
    method: 'PATCH',
    headers: auth,
    body: {
      modelEndpoints: [
        {
          id: ENDPOINT,
          label: 'Way back',
          api: 'anthropic',
          baseUrl: 'http://127.0.0.1:9',
          models: ['none'],
        },
      ],
    },
  });
  await api(`/api/providers/endpoints/${ENDPOINT}/key`, {
    method: 'PUT',
    headers: auth,
    body: { value: ENDPOINT_KEY },
  });
  // A registered host for the jobs to name. No host process runs, so no fire goes further.
  const { nonce } = await api('/api/auth/daemon/pair/start', { method: 'POST', headers: auth });
  await api('/api/auth/daemon/register/complete', {
    method: 'POST',
    body: { nonce, hostId: HOST_ID, label: 'way-back', publicKey: newPublicKey() },
  });
  const state = { auth, credential, jobs: [], chats: [] };
  const seeded = 'made by the old server';
  state.jobs.push({ name: seeded, ...(await makeHook(auth, seeded)) });
  await checkAll(state, { old: true });
  await stop();
  if (misses.length) throw new Error('the old server fails its own checks, so nothing is proved');

  const before = { files: plainSecretFiles(), accountKey: accountPrivateKey() };
  for (const file of ['local-admin.token', 'internal.token', 'relay.key']) {
    if (!before.files.has(file)) throw new Error(`the old server wrote no data/${file}`);
  }
  if (![...before.files.keys()].some((file) => file.endsWith('.link-secret'))) {
    throw new Error('the old server wrote no artifact .link-secret');
  }
  if (!before.accountKey) throw new Error('the old server wrote no account userPrivateKey');

  console.log('2. the new server opens it, restarts twice and writes to it');
  for (const boot of ['new-first', 'new-restart-1']) {
    await start(newTree, boot);
    await stop();
  }
  await start(newTree, 'new-restart-2');
  const [first] = state.jobs;
  first.name = 'renamed by the new server';
  await api(`/api/jobs/${first.jobId}`, {
    method: 'PATCH',
    headers: auth,
    body: { name: first.name },
  });
  first.oldSecret = first.secret;
  ({ secret: first.secret } = await api(`/api/addresses/${first.address}/rotate-secret`, {
    method: 'POST',
    headers: auth,
    body: { keepOldFor: 'none' },
  }));
  const name = 'restricted, made by the new server';
  state.jobs.push({
    name,
    restricted: true,
    ...(await makeHook(auth, name, { restricted: true })),
  });

  // An address still waiting for its sender to hand over the secret.
  const { address: waiting } = await api('/api/addresses', {
    method: 'POST',
    headers: auth,
    body: { name: 'waiting for a handshake', preset: 'notion' },
  });
  const windowOpen = async () =>
    (await api(`/api/addresses/${waiting.id}`, { headers: auth })).handshakeUntil > Date.now();
  expect(await windowOpen(), 'the new server holds the handshake window open');

  Object.assign(state, await makeChats(auth, credential));
  await checkAll(state);
  await stop();
  const restricted = state.jobs.at(-1);
  const written = jobFile(restricted.jobId);
  expect(written !== undefined, 'the restricted job has a file');
  console.log('   the plain copies an old server reads');
  checkPlainCopies(before, state);

  console.log('3. the old server starts on the folder again');
  await start(oldTree, 'old-again');
  await checkAll(state, { old: true });
  const kept = await request(`/api/addresses/${waiting.id}`, { headers: auth });
  expect(
    kept.status === 200 && JSON.parse(kept.text).name === waiting.name,
    `the address waiting for a handshake is loaded (answered ${kept.status})`,
  );
  await checkChats(state);
  await continueChats(state);
  await stop();
  expect(jobFile(restricted.jobId) === written, 'the restricted job file is there and unchanged');
  const refused = readFileSync(join(work, 'old-again.log'), 'utf8')
    .split('\n')
    .filter(
      (l) => /schema rejection|skipping|unreadable/i.test(l) && !l.includes(restricted.jobId),
    );
  expect(refused.length === 0, 'the old server refuses no record but the restricted job');
  for (const line of refused) console.log(`        ${line.slice(0, 600)}`);

  console.log('4. the new server again');
  await start(newTree, 'new-again');
  await checkAll(state);
  await stop();
}

try {
  await main();
  if (misses.length) {
    throw new Error(`${misses.length} miss(es):\n  - ${misses.join('\n  - ')}`);
  }
  console.log('way-back-proof: PASS — the old server takes the folder back');
} catch (err) {
  console.error(`way-back-proof: FAIL — ${err.message}`);
  if (host) {
    console.error(`--- end of ${host.name}-host.log`);
    console.error(readFileSync(host.logFile, 'utf8').split('\n').slice(-60).join('\n'));
    if (host.child.exitCode === null && host.child.signalCode === null) {
      process.kill(-host.child.pid, 'SIGKILL');
    }
  }
  if (server) {
    console.error(`--- end of ${server.name}.log`);
    console.error(readFileSync(server.logFile, 'utf8').split('\n').slice(-60).join('\n'));
    server.child.kill('SIGKILL');
  }
  process.exit(1);
}
// A client library's timers must not keep a finished proof running.
process.exit(0);
