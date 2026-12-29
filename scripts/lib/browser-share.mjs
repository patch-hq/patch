// The browser specs each runner takes when the layer is split (PATCH_BROWSER_SHARD).
//
// A release waits for the last runner, and Playwright's own --shard, which cuts the list into
// equal numbers of tests, gave one nearly twice the work of another. So the slow files are dealt
// out first, each to the runner with the least to do, and the rest fill up.

import { readdirSync } from 'node:fs';

/** What Playwright runs by default, which playwright.config.ts leaves as it is. */
const SPEC = /\.(?:spec|test)\.[cm]?[jt]sx?$/;

/** Timed alone, after the first runner's share. */
export const LOAD_TARGETS = 'load-targets.spec.ts';

// Seconds of work in the slowest files, from three releases on 29 December 2026. They only
// balance the runners: a file that is new, or has changed, runs all the same.
const SLOW = {
  'bad-link.spec.ts': 175,
  'sensitive-actions.spec.ts': 153,
  'meeting-mode.spec.ts': 122,
  'dictation-bad-link.spec.ts': 106,
  'account-on-device.spec.ts': 88,
  'screen-display.spec.ts': 71,
  'settings-redesign.spec.ts': 67,
  'slow-load.spec.ts': 62,
  'files.spec.ts': 58,
  'tasks.spec.ts': 55,
  'decision-dock-layout.spec.ts': 54,
  'inbox.spec.ts': 50,
  'sending.spec.ts': 47,
  'panes-and-tabs.spec.ts': 44,
  'dictation-durable.spec.ts': 38,
  'sidebar.spec.ts': 34,
  'job-editor.spec.ts': 33,
  'screens-link-down.spec.ts': 31,
  'goal-editor.spec.ts': 31,
  'tools-panel-sidebar.spec.ts': 30,
};
const ANY_OTHER = 9;
// The load targets keep a runner, which has three workers, for some 45 seconds.
const LOAD_TARGETS_WORK = 135;

/** Every spec under the e2e folder but the load targets, in order. */
export const browserSpecs = (dir) =>
  readdirSync(dir, { recursive: true })
    .filter((path) => SPEC.test(path) && path !== LOAD_TARGETS)
    .sort();

/** The files of runner `i` of `n`, in the order given. */
export function browserShare(files, i, n) {
  if (i > n) throw new Error(`there is no browser share ${i} of ${n}`);
  const seconds = (file) => SLOW[file] ?? ANY_OTHER;
  const work = Array(n).fill(0);
  if (n > 1) work[0] = LOAD_TARGETS_WORK;
  const mine = new Set();
  for (const file of files.toSorted((a, b) => seconds(b) - seconds(a))) {
    const runner = work.indexOf(Math.min(...work));
    work[runner] += seconds(file);
    if (runner === i - 1) mine.add(file);
  }
  return files.filter((file) => mine.has(file));
}
