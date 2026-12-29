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

// Seconds of work in each file with 15 or more: the median of eleven releases on 29 December 2026.
// They only balance the runners: a file that is new, or has changed, runs all the same.
const SLOW = {
  'permission-request.spec.ts': 247,
  'sensitive-actions.spec.ts': 204,
  'bad-link.spec.ts': 191,
  'dictation-bad-link.spec.ts': 113,
  'meeting-mode.spec.ts': 99,
  'account-on-device.spec.ts': 92,
  'screen-display.spec.ts': 89,
  'inbox.spec.ts': 82,
  'decision-dock-layout.spec.ts': 80,
  'slow-load.spec.ts': 70,
  'settings-redesign.spec.ts': 61,
  'files.spec.ts': 58,
  'draft-newest-edit.spec.ts': 54,
  'sending.spec.ts': 49,
  'tasks.spec.ts': 48,
  'decision-cards.spec.ts': 47,
  'panes-and-tabs.spec.ts': 46,
  'dictation-durable.spec.ts': 41,
  'screens-link-down.spec.ts': 40,
  'tools-panel-sidebar.spec.ts': 38,
  'job-webhook.spec.ts': 34,
  'goal-row.spec.ts': 32,
  'voice-bar.spec.ts': 32,
  'job-chat.spec.ts': 31,
  'job-limits.spec.ts': 30,
  'jobs-list.spec.ts': 30,
  'webhooks.spec.ts': 30,
  'browser-handoff.spec.ts': 29,
  'sidebar.spec.ts': 29,
  'snooze-sheet.spec.ts': 29,
  'composer-dictation-mode.spec.ts': 27,
  'new-chat.spec.ts': 27,
  'goal-editor.spec.ts': 26,
  'welcome.spec.ts': 25,
  'job-editor.spec.ts': 24,
  'call-streams-to-bottom.spec.ts': 23,
  'screenshot-markup.spec.ts': 23,
  'settings-voice-config.spec.ts': 23,
  'shortcuts-scope.spec.ts': 23,
  'lifecycle-views.spec.ts': 22,
  'remote-call-banner.spec.ts': 22,
  'artifact-tab.spec.ts': 21,
  'sidebar-header-overflow.spec.ts': 21,
  'composer-draft-per-chat.spec.ts': 20,
  'incoming-attachment-pins-bottom.spec.ts': 20,
  'scroll-to-top-button.spec.ts': 20,
  'task-bar.spec.ts': 20,
  'transcript-screens.spec.ts': 20,
  'turn-retries.spec.ts': 19,
  'chat-open-from-record.spec.ts': 18,
  'job-form.spec.ts': 18,
  'meeting-setup.spec.ts': 18,
  'open-intents.spec.ts': 18,
  'settings-providers.spec.ts': 18,
  'settings.spec.ts': 18,
  'tabs-drag-menus.spec.ts': 18,
  'transcript-wide-table.spec.ts': 18,
  'usage-popover.spec.ts': 18,
  'composer-skill-chip.spec.ts': 17,
  'job-script-gate.spec.ts': 17,
  'manager-view.spec.ts': 17,
  'onboarding-review-fixes.spec.ts': 17,
  'signin-approval.spec.ts': 17,
  'stream-scroll-cancel.spec.ts': 17,
  'turn-failure.spec.ts': 17,
  'welcome-machines.spec.ts': 17,
  'chat-search.spec.ts': 16,
  'composer-grows-upwards.spec.ts': 16,
  'dictation-popup.spec.ts': 16,
  'folder-collapse.spec.ts': 16,
  'job-create.spec.ts': 16,
  'job-prompt.spec.ts': 16,
  'jobs-sequence.spec.ts': 16,
  'message-time.spec.ts': 16,
  'open-in-new-window.spec.ts': 16,
  'overlay-titlebar.spec.ts': 16,
  'running-chips.spec.ts': 16,
  'settings-openai.spec.ts': 16,
  'sidebar-keyboard-tools.spec.ts': 16,
  'tab-history.spec.ts': 16,
  'account-visibility.spec.ts': 15,
  'agent-message-cards.spec.ts': 15,
  'composer-dictation-preview.spec.ts': 15,
  'composer-dictation.spec.ts': 15,
  'dark-contrast.spec.ts': 15,
  'narrow-layout.spec.ts': 15,
  'offline-send.spec.ts': 15,
  'submit-chord.spec.ts': 15,
  'tooltip-copy.spec.ts': 15,
  'view-file.spec.ts': 15,
};
const ANY_OTHER = 6;
// The load targets keep a runner, which has three workers, for a minute.
const LOAD_TARGETS_WORK = 180;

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
