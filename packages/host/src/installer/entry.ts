// esbuild entry for the artifact's `install.mjs`. Nothing but the process
// boundary lives here: exit code out, everything else in main.ts.

import { addBridgeKeyToFetch } from '@patch/wire/bridge-key';
import { patchHomeFrom } from '../config.js';
import { installerMain } from './main.js';

// The server address may be another process's relay bridge (the desktop app's).
addBridgeKeyToFetch(patchHomeFrom(process.env));

installerMain().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`patch install: ${(err as Error).stack ?? String(err)}\n`);
    process.exitCode = 70;
  },
);
