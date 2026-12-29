#!/usr/bin/env node
// host-asks-check — asking a peer something and waiting for its answer is done in ONE place per side: the core
// is packages/wire/src/peer-asks.ts, bound in packages/server/src/host-asks.ts (and `device-control.ts`) for the
// server and in packages/host/src/server-asks.ts for the host. A file that keeps a map of waiting asks and finds
// the entry by the `requestId` of a frame it heard is writing that again by hand. On the host, a file that parks
// a promise by request id behind a timer is the same thing.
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

/**
 * Whether this server source waits on a peer's answer by hand: a listener that looks a waiting entry up by the
 * `requestId` of the frame it heard. Waiting for something that carries no `requestId` (a spawn, which
 * is answered by the chat it made) is not asking.
 */
export const waitsByHand = (source) => /\.(?:get|delete)\(\s*\w+\.requestId\s*\)/.test(source);

/**
 * Whether this host source waits on the server's answer by hand: it parks a promise, looks the waiter up by a
 * request id (in a map, or by searching a list) and keeps a timer for it. A file that looks a request up by id
 * for another reason (a person's permission, a session the server opened) parks no promise on a timer.
 */
export const waitsOnServerByHand = (source) =>
  (/\.(?:get|delete)\(\s*[\w.]*requestId\s*\)/.test(source) ||
    /\.(?:find|findIndex)\(\s*\(?\w+\)?\s*=>[^;]*\.requestId\s*===/.test(source)) &&
  /new Promise/.test(source) &&
  /\b(?:setTimeout|deadline)\(/.test(source);

const SIDES = [
  {
    dir: 'packages/server/src',
    owner: new Set(['packages/server/src/host-asks.ts']),
    waits: waitsByHand,
    use: 'HostAsks or the device asks',
  },
  {
    dir: 'packages/host/src',
    owner: new Set(['packages/host/src/server-asks.ts']),
    waits: waitsOnServerByHand,
    use: 'ServerAsks',
  },
];

export function offenders() {
  return SIDES.flatMap(({ dir, owner, waits }) =>
    execFileSync('git', ['ls-files', dir], { cwd: ROOT, encoding: 'utf8' })
      .split('\n')
      .filter((f) => f.endsWith('.ts') && !owner.has(f))
      .filter((f) => waits(readFileSync(join(ROOT, f), 'utf8'))),
  ).sort();
}

if (isMain(import.meta.url)) {
  const found = offenders();
  for (const f of found) {
    const { use } = SIDES.find(({ dir }) => f.startsWith(dir));
    console.error(
      `${f}: waits for a peer's answer by hand. Use ${use} (core: packages/wire/src/peer-asks.ts).`,
    );
  }
  if (found.length > 0) process.exit(1);
  console.log('host-asks-check: ok');
}
