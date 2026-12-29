#!/usr/bin/env node
// host-asks-check — the server asks a host something and waits for its answer in ONE place
// (packages/server/src/host-asks.ts). A file that keeps a map of waiting asks and finds the entry
// by the `requestId` of a frame it heard is writing that again by hand.
//
// A ratchet: `host-asks-check.baseline.json` lists the files that still do. The check fails on a
// file that is not listed, and on a listed file that no longer matches (take it out of the list:
// `--ratchet` writes today's list). The list only ever shrinks.
//
//   node scripts/host-asks-check.mjs            # fail on a new file, or a stale entry
//   node scripts/host-asks-check.mjs --ratchet  # write today's list

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './lib/is-main.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const BASELINE = join(ROOT, 'scripts', 'host-asks-check.baseline.json');
const OWNER = new Set(['packages/server/src/host-asks.ts', 'packages/server/src/peer-asks.ts']);

/**
 * Whether this source waits on a peer's answer by hand: a listener that looks a waiting entry up by the
 * `requestId` of the frame it heard. Waiting for something that carries no `requestId` (a spawn, which
 * is answered by the chat it made) is not asking.
 */
export const waitsByHand = (source) => /\.(?:get|delete)\(\s*\w+\.requestId\s*\)/.test(source);

export function offenders() {
  const files = execFileSync('git', ['ls-files', 'packages/server/src'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((f) => f.endsWith('.ts') && !OWNER.has(f));
  return files.filter((f) => waitsByHand(readFileSync(join(ROOT, f), 'utf8'))).sort();
}

if (isMain(import.meta.url)) {
  const found = offenders();
  if (process.argv.includes('--ratchet')) {
    writeFileSync(BASELINE, `${JSON.stringify(found, null, 2)}\n`);
    console.log(`host-asks-check: ${found.length} file(s) written to the baseline`);
  } else {
    const listed = new Set(JSON.parse(readFileSync(BASELINE, 'utf8')));
    const added = found.filter((f) => !listed.has(f));
    const stale = [...listed].filter((f) => !found.includes(f));
    for (const f of added) {
      console.error(
        `${f}: waits for a host's answer by hand. Use HostAsks (packages/server/src/host-asks.ts).`,
      );
    }
    for (const f of stale)
      console.error(`${f}: no longer waits by hand. Run with --ratchet to drop it.`);
    if (added.length > 0 || stale.length > 0) process.exit(1);
    console.log(`host-asks-check: ok (${found.length} still to move)`);
  }
}
