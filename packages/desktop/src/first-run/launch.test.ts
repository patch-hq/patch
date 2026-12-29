import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { channelFor, generateServerIdentity, toBase64Url } from '@patch/relay';
import { RelayHost } from '@patch/relay/host';
import { createRelayServer, type RelayServerHandle } from '@patch/relay/server';
import { encodePairingUri } from '@patch/wire';
import { testKeyStore } from '../test-key-store.js';
import { savedFile, type SavedConnection } from './connection.js';
import { SetupFailure } from './failure.js';
import { launchPatch, type Choice, type Launch, type SetupUi } from './launch.js';

const keyStore = testKeyStore();
const readSaved = (file: string) => savedFile(file, keyStore).read();
const writeSaved = (file: string, saved: SavedConnection) => savedFile(file, keyStore).write(saved);

let server: Server;
let origin: string;
/** Where the app reaches this computer's own server, and that server's lasting address. */
const [DOOR, ADDRESS] = ['http://127.0.0.1:50999', 'http://127.0.0.1:41999'];
let scratch: string;

beforeEach(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'patch-launch-'));
  server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/auth/pair/complete')
      res.end(JSON.stringify({ credential: 'cred.jwt.value' }));
    else res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

function ui(choices: Array<Choice>) {
  const log: string[] = [];
  const impl: SetupUi = {
    choose: async () => {
      const next = choices.shift();
      if (!next) throw new Error('asked to choose again');
      return next;
    },
    progress: (m) => void log.push(`progress:${m}`),
    fail: (m, detail) => void log.push(`fail:${m}${detail ? ` [${detail}]` : ''}`),
  };
  return { impl, log };
}

const base = () => ({
  file: savedFile(join(scratch, 'connection.json'), keyStore),
  patchHome: join(scratch, '.patch'),
  label: 'Test Mac',
  deviceId: 'machine-hash',
  relayUrl: 'ws://127.0.0.1:1',
  afterHandover: async () => null,
  startLocal: async () => assert.fail('no local server expected'),
  installHost: async () => assert.fail('no host install expected'),
});

test('with a connection remembered it goes straight to the server, asking nothing', async () => {
  const file = join(scratch, 'connection.json');
  writeSaved(file, { connection: { mode: 'remote', server: origin }, credential: 'a.b.c' });
  const asked = ui([]);
  const launch = await launchPatch({ ...base(), ui: asked.impl });
  assert.equal(launch.origin, origin);
  assert.equal(launch.credential, 'a.b.c');
  assert.equal(launch.firstRun, false);
  assert.equal(launch.mode, 'remote');
  assert.deepEqual(asked.log, []);
  await launch.stop();
});

test('a first run asks, and "on my server" pairs with the code, remembers the answer, and opens it', async () => {
  const asked = ui([{ kind: 'remote', input: encodePairingUri({ nonce: 'n1', server: origin }) }]);
  const launch = await launchPatch({ ...base(), ui: asked.impl });
  assert.equal(launch.origin, origin);
  assert.equal(launch.credential, 'cred.jwt.value');
  assert.equal(launch.firstRun, true);
  assert.deepEqual(readSaved(join(scratch, 'connection.json')), {
    connection: { mode: 'remote', server: origin },
    credential: 'cred.jwt.value',
  });
  await launch.stop();
});

test('joining with "run agents here" installs a host for the joined account, then remembers it', async () => {
  const installed: unknown[] = [];
  const asked = ui([
    {
      kind: 'remote',
      input: encodePairingUri({ nonce: 'n1', server: origin }),
      host: { name: 'Work Mac' },
    },
  ]);
  const launch = await launchPatch({
    ...base(),
    ui: asked.impl,
    installHost: async (o, credential, name) => void installed.push([o, credential, name]),
  });
  assert.deepEqual(installed, [[origin, 'cred.jwt.value', 'Work Mac']]);
  assert.ok(asked.log.includes('progress:host'));
  assert.equal(readSaved(join(scratch, 'connection.json'))?.credential, 'cred.jwt.value');
  await launch.stop();
});

test('a failed host install is reported, nothing is remembered, and the question is asked again', async () => {
  const code = () => encodePairingUri({ nonce: 'n1', server: origin });
  const asked = ui([
    { kind: 'remote', input: code(), host: { name: 'Work Mac' } },
    { kind: 'remote', input: code() },
  ]);
  let first = true;
  const launch = await launchPatch({
    ...base(),
    ui: asked.impl,
    installHost: async () => {
      if (first) {
        first = false;
        throw new Error('Installing the host failed (1)');
      }
    },
  });
  assert.match(asked.log.find((l) => l.startsWith('fail:')) ?? '', /Installing the host failed/);
  await launch.stop();
});

test('a code that does not work is reported on the page and the question is asked again', async () => {
  const asked = ui([
    { kind: 'remote', input: 'not a code' },
    { kind: 'remote', input: encodePairingUri({ nonce: 'n1', server: origin }) },
  ]);
  const launch = await launchPatch({ ...base(), ui: asked.impl });
  assert.equal(asked.log.filter((l) => l.startsWith('fail:')).length, 1);
  assert.match(asked.log.find((l) => l.startsWith('fail:')) ?? '', /patch-pair/);
  assert.equal(launch.credential, 'cred.jwt.value');
  await launch.stop();
});

test('nothing is remembered from an attempt that failed', async () => {
  const asked = ui([{ kind: 'remote', input: 'nope' }]);
  await assert.rejects(launchPatch({ ...base(), ui: asked.impl }), /asked to choose again/);
  assert.equal(existsSync(join(scratch, 'connection.json')), false);
});

test('"on this Mac" brings up the local server and host, and opens the server on loopback', async () => {
  const stopped: string[] = [];
  const asked = ui([{ kind: 'local', name: 'Test Mac' }]);
  const launch = await launchPatch({
    ...base(),
    ui: asked.impl,
    startLocal: async (existing, progress) => {
      progress('server');
      const saved = {
        connection: { mode: 'local' as const, port: 41999 },
        credential: 'local.jwt.value',
      };
      assert.equal(existing, null);
      writeSaved(join(scratch, 'connection.json'), saved);
      return {
        saved,
        server: { origin: DOOR, address: ADDRESS, stop: async () => void stopped.push('server') },
      };
    },
  });
  assert.equal(launch.origin, DOOR);
  assert.equal(launch.address, ADDRESS);
  assert.equal(launch.credential, 'local.jwt.value');
  assert.equal(launch.firstRun, true);
  assert.equal(launch.mode, 'local');
  assert.deepEqual(asked.log, ['progress:server']);
  await launch.stop();
  assert.deepEqual(stopped, ['server']);
});

test('a later launch of a local setup starts the same server on the same port', async () => {
  writeSaved(join(scratch, 'connection.json'), {
    connection: { mode: 'local', port: 41999 },
    credential: 'l.j.t',
  });
  let given: unknown;
  const launch = await launchPatch({
    ...base(),
    ui: ui([]).impl,
    startLocal: async (existing) => {
      given = existing;
      return {
        saved: existing as never,
        server: { origin: DOOR, address: ADDRESS, stop: async () => undefined },
      };
    },
  });
  assert.deepEqual(given, { connection: { mode: 'local', port: 41999 }, credential: 'l.j.t' });
  assert.equal(launch.origin, DOOR);
  assert.equal(launch.address, ADDRESS);
  assert.equal(launch.firstRun, false);
  assert.equal(launch.mode, 'local');
});

test('a failed local setup is reported on the page and can be tried again', async () => {
  const asked = ui([
    { kind: 'local', name: 'Test Mac' },
    { kind: 'local', name: 'Test Mac' },
  ]);
  let tries = 0;
  const launch = await launchPatch({
    ...base(),
    ui: asked.impl,
    startLocal: async () => {
      if (tries++ === 0) throw new Error('curl: (7) Failed to connect');
      return {
        saved: { connection: { mode: 'local', port: 41999 }, credential: 'l.j.t' },
        server: { origin: DOOR, address: ADDRESS, stop: async () => undefined },
      };
    },
  });
  assert.match(asked.log.find((l) => l.startsWith('fail:')) ?? '', /curl: \(7\)/);
  assert.equal(tries, 2);
  assert.equal(launch.origin, DOOR);
  assert.equal(launch.address, ADDRESS);
});

test('a retry carries on from what the failed attempt had already saved, rather than starting the account again', async () => {
  const asked = ui([
    { kind: 'local', name: 'Test Mac' },
    { kind: 'local', name: 'Test Mac' },
  ]);
  const given: unknown[] = [];
  const launch = await launchPatch({
    ...base(),
    ui: asked.impl,
    startLocal: async (existing) => {
      given.push(existing);
      if (given.length === 1) {
        // Got as far as making the account, then the host install failed.
        writeSaved(join(scratch, 'connection.json'), {
          connection: { mode: 'local', port: 41999 },
          credential: 'l.j.t',
        });
        throw new Error('host install failed');
      }
      return {
        saved: existing as never,
        server: { origin: DOOR, address: ADDRESS, stop: async () => undefined },
      };
    },
  });
  assert.equal(given[0], null);
  assert.deepEqual(given[1], { connection: { mode: 'local', port: 41999 }, credential: 'l.j.t' });
  assert.equal(launch.origin, DOOR);
  assert.equal(launch.address, ADDRESS);
});

test('a relayed server is opened through a bridge on this Mac, which remembers its port', async () => {
  const relay: RelayServerHandle = await createRelayServer({ port: 0, host: '127.0.0.1' });
  const identity = generateServerIdentity();
  const host = new RelayHost({
    relayUrl: `ws://127.0.0.1:${relay.port}`,
    identity,
    target: origin,
  });
  host.start();
  for (let i = 0; i < 200 && !host.status().connected; i++)
    await new Promise((r) => setTimeout(r, 10));
  let launch: Launch | undefined;
  try {
    const code = encodePairingUri({
      nonce: 'nn',
      relay: {
        url: `ws://127.0.0.1:${relay.port}`,
        channel: channelFor(identity.publicKey),
        serverKey: toBase64Url(identity.publicKey),
      },
    });
    launch = await launchPatch({ ...base(), ui: ui([{ kind: 'remote', input: code }]).impl });
    const bridge = new URL(launch.origin);
    assert.equal(bridge.hostname, '127.0.0.1');
    assert.equal(launch.credential, 'cred.jwt.value');
    const through = await fetch(`${bridge.origin}/anything`);
    assert.deepEqual(await through.json(), { ok: true, path: '/anything' });
    assert.equal(readSaved(join(scratch, 'connection.json'))?.connection.mode, 'relay');
    await launch.stop();
    launch = undefined;

    // The next launch brings the bridge up again on the same port.
    const again = await launchPatch({ ...base(), ui: ui([]).impl });
    assert.equal(again.origin, bridge.origin);
    assert.equal((await fetch(`${bridge.origin}/second`)).status, 200);
    await again.stop();
  } finally {
    await launch?.stop();
    host.stop();
    await relay.close();
  }
});

test('Try again after a failed host install reuses the credential from the pairing that worked', async () => {
  // The code is single-use: the server answers a second pairing with it by refusing.
  let pairings = 0;
  server.removeAllListeners('request');
  server.on('request', (req, res) => {
    req.resume();
    req.on('end', () => {
      pairings++;
      res.writeHead(pairings === 1 ? 200 : 400, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          pairings === 1
            ? { credential: 'cred.jwt.value', accountId: 'a', surfaceId: 's' }
            : { error: 'code already used' },
        ),
      );
    });
  });
  const input = encodePairingUri({ nonce: 'n1', server: origin });
  const asked = ui([
    { kind: 'remote', input, host: { name: 'Work Mac' } },
    { kind: 'remote', input, host: { name: 'Work Mac 2' } },
  ]);
  const installs: unknown[] = [];
  const launch = await launchPatch({
    ...base(),
    ui: asked.impl,
    installHost: async (o, credential, name) => {
      installs.push([credential, name]);
      if (installs.length === 1) throw new SetupFailure('Could not install.', 'curl: (7) no route');
    },
  });
  // One pairing only; the install ran twice, the second under the name typed on retry.
  assert.equal(pairings, 1);
  assert.deepEqual(installs, [
    ['cred.jwt.value', 'Work Mac'],
    ['cred.jwt.value', 'Work Mac 2'],
  ]);
  assert.ok(asked.log.includes('fail:Could not install. [curl: (7) no route]'));
  assert.equal(readSaved(join(scratch, 'connection.json'))?.credential, 'cred.jwt.value');
  await launch.stop();
});

test('a different code after a failed install is paired afresh', async () => {
  let pairings = 0;
  server.removeAllListeners('request');
  server.on('request', (req, res) => {
    req.resume();
    req.on('end', () => {
      pairings++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ credential: `cred.${pairings}`, accountId: 'a', surfaceId: 's' }));
    });
  });
  const asked = ui([
    {
      kind: 'remote',
      input: encodePairingUri({ nonce: 'a', server: origin }),
      host: { name: 'M' },
    },
    {
      kind: 'remote',
      input: encodePairingUri({ nonce: 'b', server: origin }),
      host: { name: 'M' },
    },
  ]);
  let first = true;
  const launch = await launchPatch({
    ...base(),
    ui: asked.impl,
    installHost: async () => {
      if (first) {
        first = false;
        throw new Error('no');
      }
    },
  });
  assert.equal(pairings, 2);
  await launch.stop();
});
