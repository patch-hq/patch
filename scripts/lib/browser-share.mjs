// The browser specs each runner takes when the layer is split (PATCH_BROWSER_SHARD).
//
// Playwright's own --shard cuts the list into equal numbers of tests, in file order. The slow
// files sit next to each other (bad-link, dictation-*), so one runner had nearly twice the work
// of another, and a release waits for the last. Dealing the files out one by one spreads them.

import { readdirSync } from 'node:fs';

/** What Playwright runs by default, which playwright.config.ts leaves as it is. */
const SPEC = /\.(?:spec|test)\.[cm]?[jt]sx?$/;

/** Timed alone, after the first runner's share. */
export const LOAD_TARGETS = 'load-targets.spec.ts';

// Those take the first runner as long as about this many files take three workers.
const LOAD_TARGETS_AS_FILES = 12;

/** Every spec under the e2e folder but the load targets, in order. */
export const browserSpecs = (dir) =>
  readdirSync(dir, { recursive: true })
    .filter((path) => SPEC.test(path) && path !== LOAD_TARGETS)
    .sort();

/** The files of runner `i` of `n`. */
export function browserShare(files, i, n) {
  if (i > n) throw new Error(`there is no browser share ${i} of ${n}`);
  const count = Array(n).fill(0);
  if (n > 1) count[0] = LOAD_TARGETS_AS_FILES;
  return files.filter(() => {
    const runner = count.indexOf(Math.min(...count));
    count[runner] += 1;
    return runner === i - 1;
  });
}
