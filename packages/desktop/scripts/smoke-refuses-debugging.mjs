#!/usr/bin/env node
// The packaged app, exactly as it ships, cannot be debugged (spec/11 § Desktop app
// hardening): asked for a debugging port it says so and exits without opening one, and
// started plainly it runs, and opens no Node inspector when asked to.
//
//   node scripts/smoke-refuses-debugging.mjs <app binary> [electron args…]
//
// It runs as a quiet instance (PATCH_USER_DATA_DIR): its own empty data, nothing on screen.

import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [image, ...appArgs] = process.argv.slice(2);
if (!image) {
  console.error('usage: smoke-refuses-debugging.mjs <app binary> [electron args…]');
  process.exit(64);
}

/** Start the app until it exits or says `until`; then what it said and how it ended. */
function run(args, until) {
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      PATCH_USER_DATA_DIR: mkdtempSync(join(tmpdir(), 'patch-refuses-')),
    };
    // Its own process group: an AppImage's app is a child of the image.
    const app = spawn(image, [...args, ...appArgs], { env, detached: true });
    let said = '';
    let ended = null;
    const stop = (why) => {
      ended ??= why;
      try {
        process.kill(-app.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    };
    const slow = setTimeout(() => stop('still running after 60s'), 60_000);
    for (const out of [app.stdout, app.stderr]) {
      out.on('data', (d) => {
        said += d;
        if (until && said.includes(until)) stop('started');
      });
    }
    app.on('close', (code) => {
      clearTimeout(slow);
      resolve({ said, ended: ended ?? `exit ${code}` });
    });
  });
}

function check(what, ok, { said, ended }) {
  if (!ok) {
    console.error(`[smoke-refuses-debugging] FAIL: ${what} (${ended})\n${said.slice(-4000)}`);
    process.exit(1);
  }
  console.log(`[smoke-refuses-debugging] ${what}`);
}

for (const name of ['remote-debugging-port=0', 'remote-debugging-pipe']) {
  const r = await run([`--${name}`]);
  const refused = r.said.includes(`does not run with --${name.split('=')[0]}:`);
  check(
    `refuses --${name}`,
    refused && r.ended === 'exit 1' && !r.said.includes('DevTools listening'),
    r,
  );
}
const plain = await run(['--inspect=0'], '[patch] start: bringing up the server');
check(
  'starts, with no Node inspector',
  plain.ended === 'started' && !plain.said.includes('Debugger listening'),
  plain,
);
