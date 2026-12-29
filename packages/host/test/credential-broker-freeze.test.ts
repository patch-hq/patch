// A deadline must not blame the server for time the host itself was frozen.
// The answer is already in the socket when the loop comes back; node runs expired timers before it reads sockets.

import { serverAsksRig } from './helpers/server-asks.js';
import { connect } from 'node:net';
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { CredentialBroker } from '../src/credentialBroker.js';

const silent = { info: () => undefined, warn: () => undefined };

describe('credential asks across a frozen host', () => {
  it('takes an answer that arrived before the deadline although the host could not read it', async () => {
    // The server is another thread, as it is another machine: it answers while the host is frozen.
    const server = new Worker(
      `const { createServer } = require('node:net');
       const { parentPort } = require('node:worker_threads');
       const s = createServer((c) => c.once('data', () => setTimeout(() => c.write('answer\\n'), 100)));
       s.listen(0, '127.0.0.1', () => parentPort.postMessage(s.address().port));`,
      { eval: true },
    );
    const port = await new Promise<number>((r) => server.once('message', r));
    const host = connect(port, '127.0.0.1');
    await new Promise((r) => host.once('connect', r));

    let asked = '';
    const rig = serverAsksRig({
      onSend: (e) => {
        asked = (e as { requestId: string }).requestId;
        host.write('ask\n');
      },
    });
    const broker = new CredentialBroker({
      hostId: 'h',
      asks: rig.asks,
      logger: silent,
      timeoutMs: 100,
    });
    host.on('data', () => {
      // Whatever arrives is the server's answer to the one ask.
      broker.answer({ type: 'credential.response', requestId: asked, value: 'v' } as never);
    });

    const ask = broker.get('claude', 'a', { purpose: 'test' });
    const outcome = ask.then(
      () => 'answered',
      (e: Error) => e.name,
    );
    // The host is frozen past the deadline, after the server has already answered.
    const until = Date.now() + 300;
    while (Date.now() < until);

    expect(await outcome).toBe('answered');
    host.destroy();
    await server.terminate();
  });
});
