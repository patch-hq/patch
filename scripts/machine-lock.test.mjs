import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import test from 'node:test';
import { withMachineLock } from './lib/machine-lock.mjs';

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

test('everyone who asks gets a turn, one at a time', async () => {
  const port = await freePort();
  let inside = 0;
  const turns = [];
  await Promise.all(
    [1, 2, 3, 4].map((n) =>
      withMachineLock({ port, holder: `run ${n}` }, async () => {
        assert.equal(++inside, 1);
        await new Promise((done) => setImmediate(done));
        turns.push(n);
        inside--;
      }),
    ),
  );
  assert.deepEqual(turns.sort(), [1, 2, 3, 4]);
});

test('a holder that is killed frees it, and whoever waits is told who has it', async () => {
  const port = await freePort();
  const lib = new URL('./lib/machine-lock.mjs', import.meta.url).href;
  const script = `import { withMachineLock } from ${JSON.stringify(lib)};
    await withMachineLock({ port: ${port}, holder: 'the other clone' }, () => {
      console.log('held');
      return new Promise(() => {});
    });`;
  const other = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await once(other.stdout, 'data');
  const waitedFor = [];
  const onWait = (holder) => {
    waitedFor.push(holder);
    other.kill('SIGKILL');
  };
  assert.equal(await withMachineLock({ port, holder: 'me', onWait }, async () => 'mine'), 'mine');
  assert.deepEqual(waitedFor, ['the other clone']);
});

test('stopping while waiting gives up the place in the queue', async () => {
  const port = await freePort();
  const stop = new AbortController();
  await withMachineLock({ port, holder: 'first' }, async () => {
    const waiting = withMachineLock(
      { port, holder: 'second', signal: stop.signal, onWait: () => stop.abort() },
      async () => assert.fail('ran after being stopped'),
    );
    await assert.rejects(waiting, { name: 'AbortError' });
  });
});

test('a failure inside frees it', async () => {
  const port = await freePort();
  const fail = async () => {
    throw new Error('broken');
  };
  await assert.rejects(withMachineLock({ port, holder: 'a' }, fail), /broken/);
  assert.equal(await withMachineLock({ port, holder: 'b' }, async () => 1), 1);
});
