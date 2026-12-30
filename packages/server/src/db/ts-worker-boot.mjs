// Source-mode worker entry: node does not map `.js` imports to `.ts` in a worker, so tsx is registered here
// before the real entry loads. Built workers (`.js`) never come through this file.
//
// A test run compiles this source once and names the folder in PATCH_TEST_COMPILED_SERVER
// (scripts/vitest/compile-server-workers.ts). A worker loads from there when everything it loads is this
// package's source; a module a test supplies imports the `.ts` files, and one worker must not hold both copies.

import { workerData } from 'node:worker_threads';

const source = new URL('../', import.meta.url).href;
const compiled = process.env.PATCH_TEST_COMPILED_SERVER;
const { entry, modules = [] } = workerData;

if (compiled && [entry, ...modules].every((url) => url.startsWith(source))) {
  const built = (url) => compiled + url.slice(source.length).replace(/\.ts$/, '.js');
  workerData.modules = modules.map(built);
  await import(built(entry));
} else {
  const { register } = await import('tsx/esm/api');
  register();
  await import(entry);
}
