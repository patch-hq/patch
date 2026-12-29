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

// Seconds of work in the slowest files: the median of ten releases on the evening of 29 December 2026.
// They only balance the runners: a file that is new, or has changed, runs all the same.
const SLOW = {
  'permission-request.spec.ts': 248,
  'sensitive-actions.spec.ts': 202,
  'bad-link.spec.ts': 192,
  'dictation-bad-link.spec.ts': 112,
  'meeting-mode.spec.ts': 105,
  'screen-display.spec.ts': 89,
  'account-on-device.spec.ts': 81,
  'decision-dock-layout.spec.ts': 78,
  'inbox.spec.ts': 74,
  'slow-load.spec.ts': 71,
  'settings-redesign.spec.ts': 63,
  'files.spec.ts': 56,
  'draft-newest-edit.spec.ts': 52,
  'tasks.spec.ts': 50,
  'sending.spec.ts': 48,
  'panes-and-tabs.spec.ts': 47,
  'decision-cards.spec.ts': 45,
  'dictation-durable.spec.ts': 40,
  'screens-link-down.spec.ts': 38,
  'tools-panel-sidebar.spec.ts': 38,
  'voice-bar.spec.ts': 32,
  'job-webhook.spec.ts': 31,
  'goal-row.spec.ts': 30,
  'job-chat.spec.ts': 30,
  'browser-handoff.spec.ts': 29,
  'webhooks.spec.ts': 29,
  'jobs-list.spec.ts': 28,
  'new-chat.spec.ts': 28,
  'snooze-sheet.spec.ts': 28,
  'job-limits.spec.ts': 27,
  'composer-dictation-mode.spec.ts': 26,
  'welcome.spec.ts': 26,
  'lifecycle-views.spec.ts': 24,
  'sidebar.spec.ts': 24,
};
const ANY_OTHER = 8;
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
