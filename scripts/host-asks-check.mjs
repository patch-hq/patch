#!/usr/bin/env node
// host-asks-check — the server asks a host something and waits for its answer in ONE place
// (packages/server/src/peer-asks.ts, bound in `host-asks.ts` and `device-control.ts`). A file that keeps a
// map of waiting asks and finds the entry by the `requestId` of a frame it heard is writing that again by hand.
//
// It fails on any file that does.
//
//   node scripts/host-asks-check.mjs

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './lib/is-main.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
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
  for (const f of found) {
    console.error(
      `${f}: waits for a peer's answer by hand. Use HostAsks or the device asks (packages/server/src/peer-asks.ts).`,
    );
  }
  if (found.length > 0) process.exit(1);
  console.log('host-asks-check: ok');
}
