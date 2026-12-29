import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateServerIdentity, channelFor, claimPairSlot, toBase64Url } from '@patch/relay';
import { RelayHost } from '@patch/relay/host';
import { createRelayServer, type RelayServerHandle } from '@patch/relay/server';
import { encodePairingUri } from '@patch/wire';
import {
  answerTypedCode,
  checkTypedCode,
  openTypedCode,
  registerTypedCode,
  sealTypedCode,
  type TypedCodeParties,
  type TypedCodeRecord,
  type TypedCodeServer,
} from '@patch/auth/typed-code';
import { joinServer, joinWithCode } from './join.js';
import { SetupFailure } from './failure.js';

let server: Server;
let origin: string;
let seen: { path?: string; body?: Record<string, unknown> };
let answer: { status: number; body: unknown };
/** The code this server is showing, and what it has seen of the exchange for it. */
let shown: { record: TypedCodeRecord; parties: TypedCodeParties } | null;
let requests: string[];
let wire: string;
let state = '';
let sessionKey = '';

async function show(code: string, at: TypedCodeServer): Promise<void> {
  const parties = { slot: code.slice(0, 3), server: at };
  shown = { record: await registerTypedCode(code, parties), parties };
}

/** The server's side of the typed-code exchange; `answer` is what a proven device is told. */
async function exchange(
  path: string,
  body: Record<string, string>,
): Promise<{ status: number; body: unknown }> {
  if (!shown) return { status: 404, body: { error: 'Not Found' } };
  if (path.endsWith('/start')) {
    const begun = await answerTypedCode(shown.record, shown.parties, body['request']!);
    state = begun.state;
    return { status: 200, body: { attempt: 'att', response: begun.response } };
  }
  const key = await checkTypedCode(state, shown.parties, body['proof']!);
  if (!key) return { status: 400, body: { error: 'That code is not right.' } };
  sessionKey = key;
  seen.body = openTypedCode(key, 'device', body['sealed']!) as Record<string, unknown>;
  return answer.status === 200
    ? { status: 200, body: { sealed: sealTypedCode(sessionKey, 'server', answer.body) } }
    : answer;
}

beforeEach(async () => {
  seen = {};
  shown = null;
  requests = [];
  wire = '';
  answer = { status: 200, body: { credential: 'cred.jwt.value', accountId: 'a', surfaceId: 's' } };
  server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(parts).toString() || '{}';
      requests.push(req.url!);
      wire += raw;
      const reply = (out: { status: number; body: unknown }): void => {
        res.writeHead(out.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(out.body));
      };
      if (req.url!.startsWith('/api/auth/pair/code/')) {
        seen.path = req.url;
        void exchange(req.url!, JSON.parse(raw)).then(reply);
        return;
      }
      seen = { path: req.url, body: JSON.parse(raw) };
      reply(answer);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

test('a code naming a server pairs with it directly and remembers its address', async () => {
  const joined = await joinServer(encodePairingUri({ nonce: 'N0nce', server: origin }), {
    label: 'Tom’s Mac',
    deviceId: 'machine-hash',
  });
  assert.deepEqual(joined, {
    connection: { mode: 'remote', server: origin },
    credential: 'cred.jwt.value',
  });
  assert.equal(seen.path, '/api/auth/pair/complete');
  assert.equal(seen.body?.['nonce'], 'N0nce');
  assert.equal(seen.body?.['clientType'], 'surface-desktop');
  assert.equal(seen.body?.['label'], 'Tom’s Mac');
  assert.equal(seen.body?.['deviceId'], 'machine-hash');
  assert.match(String(seen.body?.['devicePublicKey']), /^[A-Za-z0-9_-]{43}$/);
});

test('pasting the code with the whitespace a terminal puts round it is fine', async () => {
  const joined = await joinServer(`\n  ${encodePairingUri({ nonce: 'n', server: origin })}  \n`, {
    label: 'x',
    deviceId: 'd',
  });
  assert.equal(joined.connection.mode, 'remote');
});

test('says why when the server refuses the code', async () => {
  answer = { status: 400, body: { error: 'pairing nonce expired' } };
  await assert.rejects(
    joinServer(encodePairingUri({ nonce: 'old', server: origin }), { label: 'x', deviceId: 'd' }),
    /pairing nonce expired/,
  );
});

test('a body the server rejects is a bug, so it says it could not join and to update here, naming the fields only in the detail', async () => {
  answer = {
    status: 400,
    body: {
      error: 'invalid body',
      issues: [{ path: ['deviceId'], message: "Unrecognized key: 'deviceId'" }],
    },
  };
  const uri = encodePairingUri({ nonce: 'n1', server: origin });
  await assert.rejects(joinServer(uri, { label: 'Mac', deviceId: 'd1' }), (e: Error) => {
    assert.ok(e instanceof SetupFailure);
    assert.match(e.message, /Couldn’t join\. Update Patch on this computer, then try again\./);
    // Older releases are served, so it never tells the person to update "both".
    assert.doesNotMatch(e.message, /both|different versions|invalid body/);
    assert.equal(e.detail, "deviceId: Unrecognized key: 'deviceId'");
    return true;
  });
});

test('a spent or unknown code says so in words, not in the server’s codes', async () => {
  for (const error of ['unknown code', 'code already used', 'code expired']) {
    answer = { status: 400, body: { error } };
    await assert.rejects(
      joinServer(encodePairingUri({ nonce: 'x', server: origin }), { label: 'x', deviceId: 'd' }),
      /That code has expired or been used\. Make a new one on your other device\./,
    );
  }
});

test('says so when the server cannot be reached, and what to do, with the raw error behind the detail', async () => {
  await assert.rejects(
    joinServer(encodePairingUri({ nonce: 'n', server: 'http://127.0.0.1:1' }), {
      label: 'x',
      deviceId: 'd',
    }),
    (e: Error) => {
      assert.ok(e instanceof SetupFailure);
      assert.match(e.message, /Couldn’t reach http:\/\/127\.0\.0\.1:1\. Check the address/);
      assert.doesNotMatch(e.message, /fetch failed/);
      assert.match(String(e.detail), /fetch failed|ECONNREFUSED/);
      return true;
    },
  );
});

test('says so when what came back is not a credential', async () => {
  answer = { status: 200, body: { nope: true } };
  await assert.rejects(
    joinServer(encodePairingUri({ nonce: 'n', server: origin }), { label: 'x', deviceId: 'd' }),
    /no credential/,
  );
});

test('refuses what is not a pairing code, naming the thing it wanted', async () => {
  await assert.rejects(
    joinServer('https://patch.example.com', { label: 'x', deviceId: 'd' }),
    /patch-pair/,
  );
  await assert.rejects(joinServer('', { label: 'x', deviceId: 'd' }), /patch-pair/);
});

test('a code naming a relay pairs through it, end to end, and keeps the bridge port to listen on', async () => {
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
  try {
    const code = encodePairingUri({
      nonce: 'viaRelay',
      relay: {
        url: `ws://127.0.0.1:${relay.port}`,
        channel: channelFor(identity.publicKey),
        serverKey: toBase64Url(identity.publicKey),
      },
    });
    const joined = await joinServer(code, {
      label: 'x',
      deviceId: 'd',
      bridgePort: async () => 45678,
    });
    assert.equal(joined.credential, 'cred.jwt.value');
    assert.equal(joined.connection.mode, 'relay');
    assert.equal((joined.connection as { port: number }).port, 45678);
    assert.equal(seen.body?.['nonce'], 'viaRelay');
  } finally {
    host.stop();
    await relay.close();
  }
});

test('says so when the server behind a relay is not there', async () => {
  const relay = await createRelayServer({ port: 0, host: '127.0.0.1' });
  try {
    const id = generateServerIdentity();
    const code = encodePairingUri({
      nonce: 'n',
      relay: {
        url: `ws://127.0.0.1:${relay.port}`,
        channel: channelFor(id.publicKey),
        serverKey: toBase64Url(id.publicKey),
      },
    });
    await assert.rejects(
      joinServer(code, { label: 'x', deviceId: 'd', bridgePort: async () => 1 }),
      (e: Error) => {
        assert.ok(e instanceof SetupFailure);
        assert.match(e.message, /Couldn’t reach your other Patch through the relay/);
        assert.match(String(e.detail), /offline/);
        return true;
      },
    );
  } finally {
    await relay.close();
  }
});

// A typed code (spec/10 § Short pairing code): the relay is asked which servers hold
// the slot, and each proves it has the code before it is sent anything about this device.
async function withRelayedServer(
  body: (ctx: {
    relayUrl: string;
    identity: ReturnType<typeof generateServerIdentity>;
  }) => Promise<void>,
): Promise<void> {
  const relay = await createRelayServer({ port: 0, host: '127.0.0.1' });
  const relayUrl = `ws://127.0.0.1:${relay.port}`;
  const identity = generateServerIdentity();
  const host = new RelayHost({ relayUrl, identity, target: origin });
  host.start();
  for (let i = 0; i < 200 && !host.status().connected; i++)
    await new Promise((r) => setTimeout(r, 10));
  try {
    await body({ relayUrl, identity });
  } finally {
    host.stop();
    await relay.close();
  }
}

const opts = (relayUrl: string) => ({ label: 'Studio', deviceId: 'd', relayUrl });

test('a typed code finds its server through the relay and pairs without sending the code', async () => {
  await withRelayedServer(async ({ relayUrl, identity }) => {
    await claimPairSlot(relayUrl, identity, '7KQ', Date.now() + 60_000);
    await show('7KQM4X2P', { serverKey: toBase64Url(identity.publicKey) });
    const joined = await joinWithCode('7kq-m4x2p', {
      ...opts(relayUrl),
      bridgePort: async () => 45679,
    });
    assert.equal(joined.credential, 'cred.jwt.value');
    assert.deepEqual(joined.connection, {
      mode: 'relay',
      relay: {
        url: relayUrl,
        channel: channelFor(identity.publicKey),
        serverKey: toBase64Url(identity.publicKey),
      },
      port: 45679,
    });
    assert.equal(seen.body?.['label'], 'Studio');
    assert.doesNotMatch(wire, /M4X2P/);
    // The device's key travels sealed, not in the clear.
    assert.ok(!wire.includes(String(seen.body?.['devicePublicKey'])));
  });
});

test('a typed code nobody holds says so in words', async () => {
  await withRelayedServer(async ({ relayUrl }) => {
    await assert.rejects(
      joinWithCode('ZZZ-ZZZZZ', opts(relayUrl)),
      /No Patch is showing that code/,
    );
  });
});

test('a wrong code sends nothing after the proof fails, and a malformed one is refused before dialling', async () => {
  await withRelayedServer(async ({ relayUrl, identity }) => {
    await claimPairSlot(relayUrl, identity, '7KQ', Date.now() + 60_000);
    await show('7KQM4X2P', { serverKey: toBase64Url(identity.publicKey) });
    await assert.rejects(joinWithCode('7KQ-AAAAA', opts(relayUrl)), /not right/);
    assert.deepEqual(requests, ['/api/auth/pair/code/start']);
    await assert.rejects(joinWithCode('7KQ', opts(relayUrl)), /eight characters/);
    await assert.rejects(joinWithCode('7KQ-M4X', opts(relayUrl)), /from an older Patch/);
    assert.equal(requests.length, 1);
  });
});

test('a server without the exchange is told to update', async () => {
  await withRelayedServer(async ({ relayUrl, identity }) => {
    await claimPairSlot(relayUrl, identity, '7KQ', Date.now() + 60_000);
    await assert.rejects(
      joinWithCode('7KQ-M4X2P', opts(relayUrl)),
      /Update Patch on your other device/,
    );
  });
});

// A server with a public address and no relay channel: the slot names its address,
// and the exchange goes to it over HTTPS (here, loopback http) rather than the relay.
async function withDirectory(body: (relayUrl: string) => Promise<void>): Promise<void> {
  const relay = await createRelayServer({ port: 0, host: '127.0.0.1' });
  try {
    await body(`ws://127.0.0.1:${relay.port}`);
  } finally {
    await relay.close();
  }
}

const claimAt = (relayUrl: string, slot: string, at: string): Promise<void> =>
  claimPairSlot(relayUrl, generateServerIdentity(), slot, Date.now() + 60_000, fetch, at);

test('a typed code for a public-address server pairs with it directly, not through the relay', async () => {
  await withDirectory(async (relayUrl) => {
    await claimAt(relayUrl, '7KQ', origin);
    await show('7KQM4X2P', { server: origin });
    const joined = await joinWithCode('7kq-m4x2p', opts(relayUrl));
    assert.deepEqual(joined, {
      connection: { mode: 'remote', server: origin },
      credential: 'cred.jwt.value',
    });
    assert.deepEqual(requests, ['/api/auth/pair/code/start', '/api/auth/pair/code/finish']);
  });
});

test('an address someone else listed cannot send this computer’s request on to another host', async () => {
  await withDirectory(async (relayUrl) => {
    // `origin` stands for a machine on this computer's own network.
    const squatter = createServer((_req, res) => {
      res.writeHead(307, { location: `${origin}/any/path` }).end();
    });
    await new Promise<void>((r) => squatter.listen(0, '127.0.0.1', r));
    try {
      const { port } = squatter.address() as AddressInfo;
      await claimAt(relayUrl, '7KQ', `http://127.0.0.1:${port}`);
      await assert.rejects(joinWithCode('7KQ-M4X2P', opts(relayUrl)), SetupFailure);
      assert.deepEqual(requests, []);
    } finally {
      await new Promise<void>((r) => squatter.close(() => r()));
    }
  });
});

test('a server found through the relay is asked before any listed address', async () => {
  await withRelayedServer(async ({ relayUrl, identity }) => {
    let asked = 0;
    const squatter = createServer((_req, res) => {
      asked++;
      res.writeHead(404).end('{}');
    });
    await new Promise<void>((r) => squatter.listen(0, '127.0.0.1', r));
    try {
      const { port } = squatter.address() as AddressInfo;
      await claimAt(relayUrl, '7KQ', `http://127.0.0.1:${port}`);
      await claimPairSlot(relayUrl, identity, '7KQ', Date.now() + 60_000);
      await show('7KQM4X2P', { serverKey: toBase64Url(identity.publicKey) });
      const joined = await joinWithCode('7KQ-M4X2P', opts(relayUrl));
      assert.equal(joined.connection.mode, 'relay');
      assert.equal(asked, 0);
    } finally {
      await new Promise<void>((r) => squatter.close(() => r()));
    }
  });
});

test('a server passing the exchange on to the one showing the code gets nothing', async () => {
  await withDirectory(async (relayUrl) => {
    // The code is shown by a server elsewhere; this address forwards to it.
    await claimAt(relayUrl, '7KQ', origin);
    await show('7KQM4X2P', { server: 'https://the-real-one.example' });
    await assert.rejects(joinWithCode('7KQ-M4X2P', opts(relayUrl)), /not right/);
    assert.deepEqual(requests, ['/api/auth/pair/code/start']);
  });
});

test('an answer with no credential is refused out loud', async () => {
  await withDirectory(async (relayUrl) => {
    await claimAt(relayUrl, '7KQ', origin);
    await show('7KQM4X2P', { server: origin });
    answer = { status: 200, body: {} };
    await assert.rejects(joinWithCode('7KQ-M4X2P', opts(relayUrl)), /sent no credential/);
  });
});

test('a public-address server that is not there is named, and a wrong code is still said', async () => {
  await withDirectory(async (relayUrl) => {
    const dead = createServer();
    await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r));
    const deadOrigin = `http://127.0.0.1:${(dead.address() as AddressInfo).port}`;
    await new Promise<void>((r) => dead.close(() => r()));
    await claimAt(relayUrl, 'ABC', deadOrigin);
    await assert.rejects(
      joinWithCode('ABC-DEFGH', opts(relayUrl)),
      /Couldn’t reach http:\/\/127\.0\.0\.1:\d+\. Check the address/,
    );
    await claimAt(relayUrl, '7KQ', origin);
    await show('7KQM4X2P', { server: origin });
    await assert.rejects(joinWithCode('7KQ-AAAAA', opts(relayUrl)), /not right/);
  });
});

test('a relay that cannot be reached while typing a code says what happened, not a bare "fetch failed"', async () => {
  await assert.rejects(
    joinWithCode('7kq-m4x2p', { label: 'x', deviceId: 'd', relayUrl: 'ws://127.0.0.1:1' }),
    (e: Error) => {
      assert.ok(e instanceof SetupFailure);
      assert.match(e.message, /Couldn’t reach your other Patch through the relay/);
      assert.match(e.message, /internet connection/);
      assert.doesNotMatch(e.message, /^fetch failed$/);
      assert.ok(e.detail && e.detail.length > 0);
      return true;
    },
  );
});
