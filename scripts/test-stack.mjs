// The one Docker test setup on this computer (docker-compose.test.yml): server, host and Caddy.
//
//   pnpm test:stack                  start it and keep it up until stopped (Ctrl-C or SIGTERM)
//   pnpm test:stack -- <command>     start it, run the command against it, take it down
//
// A second caller waits for the first. Its containers and images go when it ends; anything a
// killed run left is removed by the next one. Files git does not track are not in the images.
import { once } from 'node:events';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withMachineLock } from './lib/machine-lock.mjs';
import { buildTestImage, removeTestImage, run, stopSignal } from './lib/test-images.mjs';

const LOCK_PORT = 23790;
const IMAGES = {
  'patch-test-server': 'packages/server/Dockerfile',
  'patch-test-host': 'packages/host/Dockerfile',
};
const buildArgs = {
  PATCH_GIT_SHA: 'testsha',
  PATCH_VERSION: '0.0.0-test',
  PATCH_SERVER_SHA: 'testsha',
};

const root = resolve(fileURLToPath(import.meta.url), '../..');
const command = process.argv.slice(2).filter((arg, i) => i > 0 || arg !== '--');
const signal = stopSignal();
const compose = (args, options) =>
  run('docker', ['compose', '-f', 'docker-compose.test.yml', ...args], { cwd: root, ...options });

async function start() {
  await takeDown();
  for (const [tag, dockerfile] of Object.entries(IMAGES)) {
    await buildTestImage({ root, dockerfile, tag, buildArgs, signal });
  }
  const empty = 'find /data /fixtures -mindepth 1 -delete';
  await compose(['run', '--rm', '--no-deps', '--entrypoint', 'sh', 'seed', '-c', empty], {
    signal,
  });
  try {
    await compose(['up', '-d', '--wait'], { signal });
  } catch (err) {
    if (!signal.aborted) await compose(['logs', '--tail', '60']);
    throw err;
  }
}

async function takeDown() {
  await compose(['down', '-v', '--remove-orphans']);
  for (const tag of Object.keys(IMAGES)) await removeTestImage(tag);
}

async function use() {
  if (command.length > 0) return run(command[0], command.slice(1), { signal });
  console.log('test-stack: ready on http://localhost:13000. Stop this command to take it down.');
  const open = setInterval(() => {}, 2 ** 30);
  if (!signal.aborted) await once(signal, 'abort');
  clearInterval(open);
}

try {
  await withMachineLock(
    {
      port: LOCK_PORT,
      holder: `${root} (pid ${process.pid})`,
      signal,
      onWait: (holder) => console.log(`test-stack: in use by ${holder}; waiting for it to finish.`),
    },
    async () => {
      try {
        await start();
        await use();
      } finally {
        await takeDown();
      }
    },
  );
} catch (err) {
  console.error(signal.aborted ? 'test-stack: stopped.' : `test-stack: ${err.message}`);
  process.exitCode = 1;
}
