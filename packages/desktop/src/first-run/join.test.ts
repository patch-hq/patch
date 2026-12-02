import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateServerIdentity, channelFor, claimPairSlot, toBase64Url } from '@patch/relay';
import { RelayHost } from '@patch/relay/host';
import { createRelayServer, type RelayServerHandle } from '@patch/relay/server';
import { encodePairingUri } from '@patch/wire';
import { joinServer, joinWithCode } from './join.js';
import { SetupFailure } from './failure.js';

let server: Server;
let origin: string;
let seen: { path?: string; body?: Record<string, unknown> };
let answer: { status: number; body: unknown };

beforeEach(async () => {
  seen = {};
  answer = { status: 200, body: { credential: 'cred.jwt.value', accountId: 'a', surfaceId: 's' } };
  server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      seen = { path: req.url, body: JSON.parse(Buffer.concat(parts).toString() || '{}') };
      res.writeHead(answer.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer.body));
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

// A typed code (spec/10 § Surface linking): the relay is asked which servers hold
// the slot, and only the secret half goes through the encrypted session.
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

test('a typed code finds its server through the relay and pairs with only the full code in the tunnel', async () => {
  await withRelayedServer(async ({ relayUrl, identity }) => {
    await claimPairSlot(relayUrl, identity, '7KQ', Date.now() + 60_000);
    const joined = await joinWithCode('7kq-m4x', {
      label: 'Studio',
      deviceId: 'd',
      relayUrl,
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
    assert.equal(seen.path, '/api/auth/pair/code');
    assert.equal(seen.body?.['code'], '7KQM4X');
    assert.equal(seen.body?.['label'], 'Studio');
  });
});

test('a typed code nobody holds says so in words', async () => {
  await withRelayedServer(async ({ relayUrl }) => {
    await assert.rejects(
      joinWithCode('ZZZ-ZZZ', { label: 'x', deviceId: 'd', relayUrl }),
      /No Patch is showing that code/,
    );
  });
});

test('a wrong secret is reported as such, and a malformed code before anything is dialled', async () => {
  await withRelayedServer(async ({ relayUrl, identity }) => {
    await claimPairSlot(relayUrl, identity, '7KQ', Date.now() + 60_000);
    answer = { status: 400, body: { error: 'That code is not right. Check it and try again.' } };
    await assert.rejects(
      joinWithCode('7KQ-AAA', { label: 'x', deviceId: 'd', relayUrl }),
      /not right/,
    );
    await assert.rejects(
      joinWithCode('7KQ', { label: 'x', deviceId: 'd', relayUrl }),
      /six characters/,
    );
  });
});

// A server with a public address and no relay channel: the slot names its address,
// and the typed code goes to it over HTTPS (here, loopback http) rather than the relay.
test('a typed code for a public-address server pairs with it directly, not through the relay', async () => {
  const relay = await createRelayServer({ port: 0, host: '127.0.0.1' });
  const relayUrl = `ws://127.0.0.1:${relay.port}`;
  try {
    await claimPairSlot(
      relayUrl,
      generateServerIdentity(),
      '7KQ',
      Date.now() + 60_000,
      fetch,
      origin,
    );
    const joined = await joinWithCode('7kq-m4x', { label: 'Studio', deviceId: 'd', relayUrl });
    assert.deepEqual(joined, {
      connection: { mode: 'remote', server: origin },
      credential: 'cred.jwt.value',
    });
    assert.equal(seen.path, '/api/auth/pair/code');
    assert.equal(seen.body?.['code'], '7KQM4X');
    assert.equal(seen.body?.['label'], 'Studio');
  } finally {
    await relay.close();
  }
});

test('a public-address server that is not there is named, and a wrong secret is still said', async () => {
  const relay = await createRelayServer({ port: 0, host: '127.0.0.1' });
  const relayUrl = `ws://127.0.0.1:${relay.port}`;
  try {
    const dead = createServer();
    await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r));
    const deadOrigin = `http://127.0.0.1:${(dead.address() as AddressInfo).port}`;
    await new Promise<void>((r) => dead.close(() => r()));
    await claimPairSlot(
      relayUrl,
      generateServerIdentity(),
      'ABC',
      Date.now() + 60_000,
      fetch,
      deadOrigin,
    );
    await assert.rejects(
      joinWithCode('ABC-DEF', { label: 'x', deviceId: 'd', relayUrl }),
      /Couldn’t reach http:\/\/127\.0\.0\.1:\d+\. Check the address/,
    );
    await claimPairSlot(
      relayUrl,
      generateServerIdentity(),
      '7KQ',
      Date.now() + 60_000,
      fetch,
      origin,
    );
    answer = { status: 400, body: { error: 'That code is not right. Check it and try again.' } };
    await assert.rejects(
      joinWithCode('7KQ-AAA', { label: 'x', deviceId: 'd', relayUrl }),
      /not right/,
    );
  } finally {
    await relay.close();
  }
});

test('a relay that cannot be reached while typing a code says what happened, not a bare "fetch failed"', async () => {
  await assert.rejects(
    joinWithCode('7kq-m4x', { label: 'x', deviceId: 'd', relayUrl: 'ws://127.0.0.1:1' }),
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
