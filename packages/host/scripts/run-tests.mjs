// Host test entry point. The real-Chromium suites open visible windows and
// take focus when run on a desktop, so off Linux they run in a container on a
// virtual display instead. On Linux (CI, servers) everything runs in one pass.
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withMachineLock } from '../../../scripts/lib/machine-lock.mjs';
import {
  buildTestImage,
  removeTestImage,
  run,
  stopSignal,
} from '../../../scripts/lib/test-images.mjs';

const BROWSER_TESTS = ['test/browser.test.ts'];
const LOCK_PORT = 23791;
const tag = 'patch-host-browser-tests';
const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(pkgDir, '../..');
const extraArgs = process.argv.slice(2);

function vitest(args) {
  const { status } = spawnSync('pnpm', ['exec', 'vitest', 'run', ...args, ...extraArgs], {
    cwd: pkgDir,
    stdio: 'inherit',
  });
  return status ?? 1;
}

async function browserTests() {
  const signal = stopSignal();
  const removeContainer = () => run('docker', ['rm', '-f', tag], { stdio: 'ignore' });
  await withMachineLock(
    {
      port: LOCK_PORT,
      holder: `${root} (pid ${process.pid})`,
      signal,
      onWait: (holder) => console.log(`run-tests: waiting for the browser tests of ${holder}.`),
    },
    async () => {
      try {
        await removeContainer();
        await buildTestImage({
          root,
          dockerfile: 'packages/host/Dockerfile.browser-tests',
          tag,
          signal,
        });
        await run('docker', ['run', '--name', tag, '--init', tag], { signal });
      } finally {
        await removeContainer();
        await removeTestImage(tag);
      }
    },
  );
}

if (process.platform === 'linux') process.exit(vitest([]));

process.exitCode = vitest(BROWSER_TESTS.flatMap((file) => ['--exclude', file]));
try {
  await browserTests();
} catch (err) {
  console.error(`run-tests: browser tests: ${err.message}`);
  process.exitCode = 1;
}
