#!/usr/bin/env node
// The packaged app, exactly as it ships, takes no orders from what starts it (spec/11 §
// Desktop app hardening): given a switch it does not know it says so and exits, without
// opening a debugging port, and started plainly it runs, opens no Node inspector, and
// ignores the variables tests point a run at a server and a data folder with.
//
//   node scripts/smoke-refuses-debugging.mjs <app binary> [electron args…]
//
// On Linux it runs in a blank home folder. On a Mac the shipped app takes its home from the
// system, so there it is run on a computer without Patch, as CI's is.

import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import blank from './blank-computer.cjs';

const [image, ...appArgs] = process.argv.slice(2);
if (!image) {
  console.error('usage: smoke-refuses-debugging.mjs <app binary> [electron args…]');
  process.exit(64);
}

const { home } = blank.blankComputer();
const unused = mkdtempSync(join(tmpdir(), 'patch-unused-'));
const env = {
  ...process.env,
  HOME: home,
  CFFIXED_USER_HOME: home,
  XDG_CONFIG_HOME: join(home, '.config'),
  PATCH_USER_DATA_DIR: unused,
  PATCH_DESKTOP_SERVER_URL: 'http://127.0.0.1:1/app/',
};

/** Start the app until it exits or says `until`; then what it said and how it ended. */
function run(args, until) {
  return new Promise((resolve) => {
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

for (const name of [
  'remote-debugging-port=0',
  'remote-debugging-pipe',
  'user-data-dir=/tmp/other',
  'proxy-server=127.0.0.1:1',
]) {
  const r = await run([`--${name}`]);
  const refused = r.said.includes(`does not run with --${name.split('=')[0]}:`);
  check(
    `refuses --${name}`,
    refused && r.ended === 'exit 1' && !r.said.includes('DevTools listening'),
    r,
  );
}
const FINDING = '[patch] start: finding its server';
const plain = await run([], FINDING);
check(
  'starts, and finds its server itself whatever the environment names',
  plain.ended === 'started' && readdirSync(unused).length === 0,
  plain,
);
const inspect = await run(['--inspect=0'], FINDING);
check(
  'opens no Node inspector',
  (inspect.ended === 'started' || inspect.said.includes('does not run with --inspect:')) &&
    !inspect.said.includes('Debugger listening'),
  inspect,
);
