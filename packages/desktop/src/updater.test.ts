// Unit tests for the desktop shell's update state machine.
//
// The shipped app's updater had never run once, for four independent reasons, none
// of them visible from inside the app. `diagnoseUpdater` is the fix for the
// invisibility: each historical breakage must produce a specific sentence a user
// can act on. The reducer tests then pin the rule that matters most — a failed
// check is never reported as "up to date".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testSigner, type TestSigner } from './test-release';
import {
  APP_DESCRIPTION,
  downloadVerifiedUpdate,
  fetchReleaseFile,
  type Fetch,
  fetchRelease,
  DEB_REASON,
  debName,
  diagnoseUpdater,
  conciseReason,
  feedFor,
  type Feed,
  serverFeed,
  emptyPersisted,
  initialUpdaterState,
  parsePersisted,
  persistedOf,
  savePersisted,
  reduceUpdater,
  updateUrgency,
  URGENCY_DUE_MS,
  URGENCY_OVERDUE_MS,
  type UpdaterEvent,
  restartOf,
  type UpdaterState,
} from './updater';

const AT = '2026-07-28T12:00:00.000Z';

/** A live, updatable shell — the baseline the reducer cases start from. */
function state(): UpdaterState {
  return initialUpdaterState({
    currentVersion: '0.1.317',
    gitSha: '9b8635f',
    builtAt: '2026-07-28T10:00:00.000Z',
    feedUrl: 'https://patch.tomchambers.me/api/desktop/',
    disabledReason: null,
    persisted: emptyPersisted(),
  });
}

// --- diagnoseUpdater: the four real breakages ------------------------------

test('a dev run cannot self-update, and says so', () => {
  const why = diagnoseUpdater({
    platform: 'darwin',
    isPackaged: false,
    hasUpdateConfig: false,
    version: '0.1.317',
    signed: true,
  });
  assert.match(String(why), /pnpm dev/);
});

test('a --dir build has no app-update.yml — the exact reason the shipped app never checked', () => {
  const why = diagnoseUpdater({
    platform: 'darwin',
    isPackaged: true,
    hasUpdateConfig: false,
    version: '0.1.317',
    signed: true,
  });
  assert.match(String(why), /app-update\.yml/);
  assert.match(String(why), /dist:dry|--dir/);
});

test('version 0.0.0 can never compare as older than a release', () => {
  const why = diagnoseUpdater({
    platform: 'darwin',
    isPackaged: true,
    hasUpdateConfig: true,
    version: '0.0.0',
    signed: true,
  });
  assert.match(String(why), /0\.0\.0/);
});

test('an adhoc-signed build is told it can check and download but not install', () => {
  // Measured against the real feed: an adhoc build downloads the update and then
  // fails Squirrel's signature validation. Verified that a SELF-SIGNED cert is
  // sufficient — the designated requirement carries no `anchor apple` clause — so
  // the message must not claim a Developer ID is required (spec/11 § Desktop code
  // signing).
  const why = diagnoseUpdater({
    platform: 'darwin',
    isPackaged: true,
    hasUpdateConfig: true,
    version: '0.1.317',
    signed: false,
  });
  assert.match(String(why), /adhoc/);
  assert.match(String(why), /same code-signing certificate/);
  assert.match(String(why), /not necessarily an Apple Developer ID/);
});

test('a properly packaged, versioned, signed build is not disabled', () => {
  assert.equal(
    diagnoseUpdater({
      platform: 'darwin',
      isPackaged: true,
      hasUpdateConfig: true,
      version: '0.1.317',
      signed: true,
    }),
    null,
  );
});

test('on Linux the signature is not the gate: running from the AppImage is', () => {
  const linux = { isPackaged: true, hasUpdateConfig: true, version: '0.1.317', signed: false };
  assert.equal(
    diagnoseUpdater({ ...linux, platform: 'linux', appImage: '/home/u/Patch.AppImage' }),
    null,
  );
  assert.match(String(diagnoseUpdater({ ...linux, platform: 'linux' })), /AppImage/);
});

test('an app installed from the .deb says so, and where the new one is, and never downloads', () => {
  const linux = { isPackaged: true, hasUpdateConfig: true, version: '0.1.317', signed: false };
  const why = diagnoseUpdater({ ...linux, platform: 'linux', packageType: 'deb' });
  assert.equal(why, DEB_REASON);
  assert.doesNotMatch(String(why), /AppImage/);
  // Run from an AppImage it is still an AppImage, whatever else is on the disk.
  assert.equal(
    diagnoseUpdater({ ...linux, platform: 'linux', appImage: '/x.AppImage', packageType: 'deb' }),
    null,
  );
  const url = `https://patch.test/api/desktop/${debName('1.2.3')}`;
  assert.equal(url, 'https://patch.test/api/desktop/Patch-1.2.3-amd64.deb');
  const s0 = initialUpdaterState({
    currentVersion: '1.2.0',
    gitSha: null,
    builtAt: null,
    feedUrl: 'https://patch.test/api/desktop/',
    disabledReason: why,
    persisted: emptyPersisted(),
  });
  const offered = reduceUpdater(s0, {
    type: 'available',
    version: '1.2.3',
    at: '2026-01-01T00:00:00Z',
    downloadUrl: url,
  });
  assert.equal(offered.availableVersion, '1.2.3');
  assert.equal(offered.downloadUrl, url);
  assert.equal(offered.restart, 'none');
  assert.equal(offered.downloaded, false);
  assert.equal(reduceUpdater(offered, { type: 'up-to-date', at: 'x' }).downloadUrl, null);
});

test('breakages are reported in the order a user hits them', () => {
  // Unpackaged AND unversioned AND unsigned → the unpackaged reason wins, because
  // fixing anything else first would change nothing.
  const why = diagnoseUpdater({
    platform: 'darwin',
    isPackaged: false,
    hasUpdateConfig: false,
    version: '0.0.0',
    signed: false,
  });
  assert.match(String(why), /pnpm dev/);
});

// --- the reducer ----------------------------------------------------------

test('a check in flight keeps the previous result visible', () => {
  const s = reduceUpdater(
    { ...state(), lastResult: 'up-to-date', lastCheckedAt: AT },
    { type: 'check-started' },
  );
  assert.equal(s.checking, true);
  assert.equal(s.lastResult, 'up-to-date', 'blanking it would look like "never checked"');
  assert.equal(s.lastCheckedAt, AT);
});

test('up-to-date records the check time and clears any prior availability', () => {
  const s = reduceUpdater(
    { ...state(), availableVersion: '0.1.318', downloaded: true },
    { type: 'up-to-date', at: AT },
  );
  assert.equal(s.lastResult, 'up-to-date');
  assert.equal(s.lastCheckedAt, AT);
  assert.equal(s.availableVersion, null);
  assert.equal(s.downloaded, false);
  assert.equal(s.checking, false);
});

test('an available update records the offered version', () => {
  const s = reduceUpdater(state(), { type: 'available', version: '0.1.318', at: AT });
  assert.equal(s.lastResult, 'update-available');
  assert.equal(s.availableVersion, '0.1.318');
  assert.equal(s.downloaded, false);
});

test('a downloaded update becomes installable', () => {
  const s = reduceUpdater(state(), { type: 'downloaded', version: '0.1.318', at: AT });
  assert.equal(s.lastResult, 'downloaded');
  assert.equal(s.downloaded, true);
  assert.equal(s.availableVersion, '0.1.318');
});

test('a FAILED check is never reported as up to date', () => {
  // The whole point: "I checked, nothing new" and "I could not check" must be
  // distinguishable. The old code swallowed the error entirely.
  const s = reduceUpdater(state(), {
    type: 'error',
    kind: 'check',
    message: 'ENOTFOUND feed',
    at: AT,
  });
  assert.equal(s.lastResult, 'error');
  assert.equal(s.lastError, 'ENOTFOUND feed');
  assert.equal(s.checking, false);
  assert.notEqual(s.lastResult, 'up-to-date');
});

test('an error after a successful download leaves the update installable', () => {
  const downloaded = reduceUpdater(state(), {
    type: 'downloaded',
    version: '0.1.318',
    at: AT,
  });
  const errored = reduceUpdater(downloaded, {
    type: 'error',
    kind: 'install',
    message: 'could not get code signature for running application',
    at: AT,
  });
  assert.equal(errored.downloaded, true, 'a downloaded update is still on disk');
  assert.equal(errored.availableVersion, '0.1.318');
  assert.equal(errored.lastResult, 'error');
});

// --- persistence ---------------------------------------------------------

test('last-checked survives a relaunch', () => {
  const s = reduceUpdater(state(), { type: 'up-to-date', at: AT });
  const round = parsePersisted(JSON.stringify(persistedOf(s)));
  assert.equal(round.lastCheckedAt, AT);
  assert.equal(round.lastResult, 'up-to-date');
});

test('a corrupt state file reads as "never checked", not a fabricated time', () => {
  const p = parsePersisted('{oops');
  assert.equal(p.lastCheckedAt, null);
  assert.equal(p.lastResult, null);
});

test('a state file with junk fields is sanitised rather than trusted', () => {
  const p = parsePersisted(
    JSON.stringify({
      lastCheckedAt: 42,
      lastResult: 'nonsense',
      lastError: {},
      availableVersion: 7,
    }),
  );
  assert.equal(p.lastCheckedAt, null);
  assert.equal(p.lastResult, null);
  assert.equal(p.lastError, null);
  assert.equal(p.availableVersion, null);
});

test('initial state does not claim a downloaded update survived a relaunch', () => {
  const s = initialUpdaterState({
    currentVersion: '0.1.317',
    gitSha: '9b8635f',
    builtAt: null,
    feedUrl: null,
    disabledReason: null,
    persisted: {
      lastCheckedAt: AT,
      lastResult: 'downloaded',
      lastError: null,
      availableVersion: '0.1.318',
      staleSince: AT,
    },
  });
  assert.equal(s.downloaded, false, 'the downloaded file is not re-verified on boot');
  assert.equal(s.staleSince, AT, 'but being BEHIND does survive — same build, same lag');
  assert.equal(s.lastCheckedAt, AT, 'but the check history is preserved');
  assert.equal(
    s.lastResult,
    'update-available',
    'so the panel must not still say "ready — restart to apply" for a download it no longer trusts',
  );
});

test('initial state carries the disabled reason through to the panel', () => {
  const s = initialUpdaterState({
    currentVersion: '0.0.0',
    gitSha: null,
    builtAt: null,
    feedUrl: null,
    disabledReason: 'no app-update.yml',
    persisted: emptyPersisted(),
  });
  assert.equal(s.disabledReason, 'no app-update.yml');
  assert.equal(s.checking, false);
});

// --- escalation: the shell no longer restarts itself, so "how long have you
// been behind" is the only pressure the user ever feels. -------------------

test('a shell that is not behind has no urgency at all', () => {
  assert.equal(updateUrgency(null, Date.now()), 'none');
});

test('freshly behind is the quiet level', () => {
  const now = Date.parse('2026-09-17T12:00:00Z');
  assert.equal(updateUrgency('2026-09-17T11:00:00Z', now), 'ready');
});

test('escalates to due at 8 hours, and overdue at 3 days', () => {
  const now = Date.parse('2026-09-17T12:00:00Z');
  assert.equal(updateUrgency(new Date(now - URGENCY_DUE_MS + 1000).toISOString(), now), 'ready');
  assert.equal(updateUrgency(new Date(now - URGENCY_DUE_MS).toISOString(), now), 'due');
  assert.equal(updateUrgency(new Date(now - URGENCY_OVERDUE_MS + 1000).toISOString(), now), 'due');
  assert.equal(updateUrgency(new Date(now - URGENCY_OVERDUE_MS).toISOString(), now), 'overdue');
});

test('an unparseable staleSince still shows the banner, at its quietest', () => {
  // Never silently "not stale": we know the shell is behind, we just cannot age
  // it. Going silent here would hide a real pending update.
  assert.equal(updateUrgency('not-a-date', Date.now()), 'ready');
});

test('a second update does NOT restart the staleness clock', () => {
  // The bug this prevents: Patch ships ~20x/day, so a clock reset per download
  // can never age past a few minutes and the banner would never escalate.
  let s = initialUpdaterState({
    currentVersion: '0.1.900',
    gitSha: null,
    builtAt: null,
    feedUrl: 'https://example.invalid/feed',
    disabledReason: null,
    persisted: emptyPersisted(),
  });
  s = reduceUpdater(s, { type: 'available', version: '0.1.901', at: '2026-09-14T09:00:00Z' });
  s = reduceUpdater(s, { type: 'downloaded', version: '0.1.901', at: '2026-09-14T09:01:00Z' });
  // …a day and twenty deploys later…
  s = reduceUpdater(s, { type: 'available', version: '0.1.921', at: '2026-09-15T09:00:00Z' });
  s = reduceUpdater(s, { type: 'downloaded', version: '0.1.921', at: '2026-09-15T09:01:00Z' });

  assert.equal(s.staleSince, '2026-09-14T09:00:00Z');
  assert.equal(s.availableVersion, '0.1.921', 'but the OFFERED version is the newest');
  assert.equal(updateUrgency(s.staleSince, Date.parse('2026-09-17T10:00:00Z')), 'overdue');
});

test('being up to date clears the clock, so the next lapse starts fresh', () => {
  let s = initialUpdaterState({
    currentVersion: '0.1.900',
    gitSha: null,
    builtAt: null,
    feedUrl: 'https://example.invalid/feed',
    disabledReason: null,
    persisted: emptyPersisted(),
  });
  s = reduceUpdater(s, { type: 'available', version: '0.1.901', at: '2026-09-14T09:00:00Z' });
  assert.equal(s.staleSince, '2026-09-14T09:00:00Z');
  s = reduceUpdater(s, { type: 'up-to-date', at: '2026-09-14T10:00:00Z' });
  assert.equal(s.staleSince, null);
  assert.equal(updateUrgency(s.staleSince, Date.now()), 'none');
});

test('a failed check does not clear a pending update or its clock', () => {
  // An update already on disk stays installable, and stays aged — a flaky feed
  // must not quietly reset the nag to zero.
  let s = initialUpdaterState({
    currentVersion: '0.1.900',
    gitSha: null,
    builtAt: null,
    feedUrl: 'https://example.invalid/feed',
    disabledReason: null,
    persisted: emptyPersisted(),
  });
  s = reduceUpdater(s, { type: 'downloaded', version: '0.1.901', at: '2026-09-14T09:00:00Z' });
  s = reduceUpdater(s, {
    type: 'error',
    kind: 'check',
    message: 'ENOTFOUND',
    at: '2026-09-16T09:00:00Z',
  });
  assert.equal(s.downloaded, true);
  assert.equal(s.staleSince, '2026-09-14T09:00:00Z');
});

test('staleness survives a relaunch — the same build is still behind', () => {
  // Quitting and reopening Patch for some unrelated reason is not an install,
  // so it must not look like one and reset the nag.
  const persisted = parsePersisted(
    JSON.stringify({
      lastCheckedAt: '2026-09-14T09:00:00Z',
      lastResult: 'downloaded',
      lastError: null,
      availableVersion: '0.1.901',
      staleSince: '2026-09-14T09:00:00Z',
    }),
  );
  const s = initialUpdaterState({
    currentVersion: '0.1.900',
    gitSha: null,
    builtAt: null,
    feedUrl: 'https://example.invalid/feed',
    disabledReason: null,
    persisted,
  });
  assert.equal(s.staleSince, '2026-09-14T09:00:00Z');
  assert.equal(updateUrgency(s.staleSince, Date.parse('2026-09-17T10:00:00Z')), 'overdue');
});

test('persisted state written back carries the clock', () => {
  let s = initialUpdaterState({
    currentVersion: '0.1.900',
    gitSha: null,
    builtAt: null,
    feedUrl: 'https://example.invalid/feed',
    disabledReason: null,
    persisted: emptyPersisted(),
  });
  s = reduceUpdater(s, { type: 'downloaded', version: '0.1.901', at: '2026-09-14T09:00:00Z' });
  assert.equal(persistedOf(s).staleSince, '2026-09-14T09:00:00Z');
});

test('older persisted state (no staleSince) parses as not-behind rather than throwing', () => {
  const persisted = parsePersisted(
    JSON.stringify({ lastCheckedAt: '2026-09-14T09:00:00Z', lastResult: 'up-to-date' }),
  );
  assert.equal(persisted.staleSince, null);
});

// "Patch sometimes locks up, maybe after an update" (Todoist 6hh3QMg45hVwMxp6).
// `await autoUpdater.checkForUpdates()` had no time limit: a feed that never
// answered left `checking: true` for good and the panel's "Check now" awaiting
// forever, and every hourly re-check piled another call on top.
test('createCheckRunner: a check that never answers ends as a recorded error, not a hang', async () => {
  const { createCheckRunner } = await import('./updater');
  const events: UpdaterEvent[] = [];
  const run = createCheckRunner({
    start: () => events.push({ type: 'check-started' }),
    record: (e) => events.push(e),
    check: () => new Promise<void>(() => {}),
    hasOutcomeSinceStart: () => false,
    timeoutMs: 30,
  });
  await run();
  const last = events[events.length - 1];
  assert.equal(last?.type, 'error');
  assert.match((last as { message: string }).message, /timed out/);
});

test('createCheckRunner: overlapping calls join one check', async () => {
  const { createCheckRunner } = await import('./updater');
  let calls = 0;
  let release!: () => void;
  const run = createCheckRunner({
    start: () => {},
    record: () => {},
    check: () => {
      calls += 1;
      return new Promise<void>((r) => (release = r));
    },
    hasOutcomeSinceStart: () => true,
    timeoutMs: 1000,
  });
  const a = run();
  const b = run();
  release();
  await Promise.all([a, b]);
  assert.equal(calls, 1);
});

test('createCheckRunner: a check that resolves silently is an error, never up to date', async () => {
  const { createCheckRunner } = await import('./updater');
  const events: UpdaterEvent[] = [];
  const run = createCheckRunner({
    start: () => {},
    record: (e) => events.push(e),
    check: async () => {},
    hasOutcomeSinceStart: () => false,
    timeoutMs: 1000,
  });
  await run();
  assert.equal(events.length, 1);
  assert.equal(events[0]?.type, 'error');
});

test('after installing, the relaunched shell is not still "behind" the version it now runs', () => {
  // quitAndInstall replaces the binary but update-state.json still names the
  // version that was waiting. The new process must not inherit that clock.
  const persisted = parsePersisted(
    JSON.stringify({
      lastCheckedAt: '2026-09-14T09:00:00Z',
      lastResult: 'downloaded',
      lastError: null,
      availableVersion: '0.1.901',
      staleSince: '2026-09-14T09:00:00Z',
    }),
  );
  const s = initialUpdaterState({
    currentVersion: '0.1.901',
    gitSha: null,
    builtAt: null,
    feedUrl: 'https://example.invalid/feed',
    disabledReason: null,
    persisted,
  });
  assert.equal(s.staleSince, null);
  assert.equal(s.availableVersion, null);
  assert.equal(updateUrgency(s.staleSince, Date.parse('2026-09-17T10:00:00Z')), 'none');
});

test('a newer version appearing after a download means nothing newer is installable yet', () => {
  // Restart installs whatever is on disk. If 0.1.902 has just been offered while
  // 0.1.901 is the staged one, "ready to install" must not be claimed for 0.1.902.
  let s = state();
  s = reduceUpdater(s, { type: 'downloaded', version: '0.1.901', at: AT });
  s = reduceUpdater(s, { type: 'available', version: '0.1.902', at: '2026-07-28T13:00:00Z' });
  assert.equal(s.availableVersion, '0.1.902');
  assert.equal(s.downloaded, false);
  // Re-sighting the same staged version leaves it installable.
  let t = reduceUpdater(state(), { type: 'downloaded', version: '0.1.901', at: AT });
  t = reduceUpdater(t, { type: 'available', version: '0.1.901', at: '2026-07-28T13:00:00Z' });
  assert.equal(t.downloaded, true);
});

// --- feedFor: whose releases the app takes -----------------------------------

const PROJECT_FEED = {
  url: 'https://github.com/acme/patch/releases/latest/download/',
  stableOnly: true,
};

test('an app connected to a server takes its updates from that server', () => {
  assert.deepEqual(feedFor({ origin: 'https://patch.example', own: false }, 'acme/patch'), {
    url: 'https://patch.example/api/desktop/',
    stableOnly: false,
  });
});

test('an app that runs its own server, or reached none, takes the project’s stable release', () => {
  assert.deepEqual(
    feedFor({ origin: 'http://127.0.0.1:27219', own: true }, 'acme/patch'),
    PROJECT_FEED,
  );
  assert.deepEqual(feedFor(null, 'acme/patch'), PROJECT_FEED);
});

test('initialUpdaterState: a prerelease that has been superseded by its release counts as installed', () => {
  const s = initialUpdaterState({
    currentVersion: '1.0.0',
    gitSha: null,
    builtAt: null,
    feedUrl: 'https://patch.example/api/desktop/',
    disabledReason: null,
    persisted: {
      ...emptyPersisted(),
      lastResult: 'update-available',
      availableVersion: '1.0.0-rc.1',
      staleSince: AT,
    },
  });
  assert.equal(s.availableVersion, null);
  assert.equal(s.staleSince, null);
});

test('initialUpdaterState: a release is not installed by running its older prerelease', () => {
  const s = initialUpdaterState({
    currentVersion: '1.0.0-rc.1',
    gitSha: null,
    builtAt: null,
    feedUrl: 'https://patch.example/api/desktop/',
    disabledReason: null,
    persisted: {
      ...emptyPersisted(),
      lastResult: 'update-available',
      availableVersion: '1.0.0',
      staleSince: AT,
    },
  });
  assert.equal(s.availableVersion, '1.0.0');
  assert.equal(s.staleSince, AT);
});

test('savePersisted: a write that dies midway leaves the previous file untouched', () => {
  const files = new Map<string, string>([['state.json', 'GOOD']]);
  const fs = {
    writeFile: (path: string, data: string) => {
      files.set(path, data.slice(0, 5)); // truncated, then the process dies
      throw new Error('disk full');
    },
    rename: (from: string, to: string) => {
      files.set(to, files.get(from) ?? '');
      files.delete(from);
    },
  };
  assert.throws(() => savePersisted('state.json', emptyPersisted(), fs), /disk full/);
  assert.equal(files.get('state.json'), 'GOOD');
});

test('savePersisted: a completed write lands at the target and leaves no temp file', () => {
  const files = new Map<string, string>();
  const fs = {
    writeFile: (path: string, data: string) => void files.set(path, data),
    rename: (from: string, to: string) => {
      files.set(to, files.get(from) ?? '');
      files.delete(from);
    },
  };
  const p = { ...emptyPersisted(), lastCheckedAt: AT };
  savePersisted('state.json', p, fs);
  assert.deepEqual([...files.keys()], ['state.json']);
  assert.deepEqual(parsePersisted(files.get('state.json') ?? ''), p);
});

// --- what failed: a check, or an install ----------------------------------
// The banner offers Restart for a downloaded update. A failed hourly CHECK
// (network blip) leaves that update installable and is no reason to put a raw
// error next to the button; a failed INSTALL is the one the button must show.

test('an error records whether it was a check or an install that failed', () => {
  const checked = reduceUpdater(state(), { type: 'error', kind: 'check', message: 'x', at: AT });
  assert.equal(checked.lastErrorKind, 'check');
  const installed = reduceUpdater(state(), {
    type: 'error',
    kind: 'install',
    message: 'x',
    at: AT,
  });
  assert.equal(installed.lastErrorKind, 'install');
});

test('a later successful outcome clears the error kind with the error', () => {
  const failed = reduceUpdater(state(), { type: 'error', kind: 'install', message: 'x', at: AT });
  for (const event of [
    { type: 'up-to-date', at: AT },
    { type: 'available', version: '0.1.318', at: AT },
    { type: 'downloaded', version: '0.1.318', at: AT },
  ] as UpdaterEvent[]) {
    const s = reduceUpdater(failed, event);
    assert.equal(s.lastError, null);
    assert.equal(s.lastErrorKind, null);
  }
});

test('a persisted error comes back as a check error — an install failure did not survive a relaunch', () => {
  const s = initialUpdaterState({
    currentVersion: '0.1.317',
    gitSha: null,
    builtAt: null,
    feedUrl: 'https://x/api/desktop/',
    disabledReason: null,
    persisted: { ...emptyPersisted(), lastResult: 'error', lastError: 'boom', lastCheckedAt: AT },
  });
  assert.equal(s.lastErrorKind, 'check');
  assert.equal(state().lastErrorKind, null);
});

// --- an install Squirrel has already failed says why ------------------------

const SQUIRREL =
  'Code signature at URL file:///Users/x/Library/Caches/dev.patchhq.app.ShipIt/update.abc/Patch.app/ ' +
  'did not pass validation: code failed to satisfy specified code requirement(s)';

test('an updater error becomes one short clause, without the bundle path', () => {
  assert.equal(
    conciseReason(SQUIRREL),
    'Code signature did not pass validation: code failed to satisfy specified code requirement(s)',
  );
  assert.equal(
    conciseReason('net::ERR_INTERNET_DISCONNECTED.\n    at foo'),
    'net::ERR_INTERNET_DISCONNECTED',
  );
});

test('an app-id change is reported as a one-time reinstall, not as Squirrel text', () => {
  assert.equal(
    conciseReason(
      'Could not locate update bundle for old.app.id within file:///x/ShipIt/update.abc\n    at foo',
    ),
    'this Patch is an older app id and cannot update itself; install the latest Patch from the download page once',
  );
});

// --- one owner: the restart state is derived from facts, not guessed -------------

const later = (ms: number): string => new Date(Date.parse(AT) + ms).toISOString();

test('nothing behind: nothing to restart for', () => {
  assert.equal(state().restart, 'none');
});

test('a build on the feed but not yet staged shows nothing, and staged is ready', () => {
  const found = reduceUpdater(state(), { type: 'available', version: '0.1.320', at: AT });
  assert.equal(found.restart, 'none');
  const staged = reduceUpdater(found, { type: 'downloaded', version: '0.1.320', at: later(5_000) });
  assert.equal(staged.restart, 'ready');
});

test('the same version seen again after it is staged stays ready', () => {
  const staged = reduceUpdater(state(), { type: 'downloaded', version: '0.1.320', at: AT });
  const again = reduceUpdater(staged, { type: 'available', version: '0.1.320', at: later(60_000) });
  assert.equal(again.restart, 'ready');
  assert.equal(again.downloaded, true);
});

test('a newer version after one is staged stays ready: the staged one is whole', () => {
  const staged = reduceUpdater(state(), { type: 'downloaded', version: '0.1.320', at: AT });
  const newer = reduceUpdater(staged, { type: 'available', version: '0.1.321', at: later(1) });
  assert.equal(newer.restart, 'none');
});

test('a complete web bundle waiting is ready at once: nothing else is coming for it', () => {
  const s = reduceUpdater(state(), { type: 'page-stale', since: AT });
  assert.equal(s.restart, 'ready');
  assert.equal(s.staleSince, AT);
});

test('a failed check leaves a waiting bundle ready, with the failure recorded', () => {
  const stale = reduceUpdater(state(), { type: 'page-stale', since: AT });
  const failed = reduceUpdater(stale, { type: 'error', kind: 'check', message: 'x', at: later(1) });
  assert.equal(failed.restart, 'ready');
  assert.equal(failed.lastResult, 'error');
});

test('once the bundle is running the page fact and the clock clear', () => {
  const stale = reduceUpdater(state(), { type: 'page-stale', since: AT });
  const applied = reduceUpdater(stale, { type: 'page-stale', since: null });
  assert.equal(applied.restart, 'none');
  assert.equal(applied.staleSince, null);
});

test('a staged build and a stale page are one state, with the earlier clock', () => {
  const stale = reduceUpdater(state(), { type: 'page-stale', since: AT });
  const both = reduceUpdater(stale, { type: 'downloaded', version: '0.1.320', at: later(60_000) });
  assert.equal(both.restart, 'ready');
  assert.equal(both.staleSince, AT);
});

test('pressing Restart is installing; a refused install is failed; the state is never silently ready again', () => {
  const staged = reduceUpdater(state(), { type: 'downloaded', version: '0.1.320', at: AT });
  const pressed = reduceUpdater(staged, { type: 'installing' });
  assert.equal(pressed.restart, 'installing');
  const refused = reduceUpdater(pressed, {
    type: 'error',
    kind: 'install',
    message: 'no',
    at: later(1_000),
  });
  assert.equal(refused.restart, 'failed');
  assert.equal(refused.installing, false);
});

test('a failed check while a build is being fetched leaves the banner quiet', () => {
  const found = reduceUpdater(state(), { type: 'available', version: '0.1.320', at: AT });
  const failed = reduceUpdater(found, { type: 'error', kind: 'check', message: 'x', at: later(1) });
  assert.equal(restartOf(failed), 'none');
});

// --- the app's own update: installed only when the signed release vouches for it ----

const ZIP = 'Patch-1.1.50-arm64-mac.zip';
/** The files of a release that carries this app. */
const carrying = (version: string, file = ZIP): Record<string, string> => ({
  [ZIP]: 'the app',
  [APP_DESCRIPTION]: JSON.stringify({ version, file }),
});
const buffers = (files: Record<string, string>): Record<string, Buffer> =>
  Object.fromEntries(Object.entries(files).map(([name, body]) => [name, Buffer.from(body)]));
/** What a server gives of release 1.1.60 when the app it carries is `version`. */
const release = async (signer: TestSigner, version: string, file = ZIP, stable = false) => ({
  ...buffers(carrying(version, file)),
  ...(await signer.sign('1.1.60', carrying(version, file), stable)),
});

/** One attempt to update the app running `running` from a server answering with `served`. */
async function attempt(
  signer: TestSigner,
  served: Record<string, Buffer>,
  downloaded: string,
  running = '1.1.42',
  feed: Feed = serverFeed('https://patch.example'),
) {
  const file = join(mkdtempSync(join(tmpdir(), 'patch-update-')), ZIP);
  let downloads = 0;
  const get: Fetch = async (url) => {
    const body = url.startsWith(feed.url) ? served[url.slice(feed.url.length)] : undefined;
    return body ? new Response(body) : new Response('no', { status: 404 });
  };
  const outcome = downloadVerifiedUpdate({
    release: () => fetchRelease(feed, signer.verifier, get),
    description: () => fetchReleaseFile(feed, APP_DESCRIPTION, get),
    verifier: signer.verifier,
    running,
    download: async () => {
      downloads += 1;
      writeFileSync(file, downloaded);
      return file;
    },
  });
  return { file, outcome, downloads: () => downloads };
}

test('a downloaded app update the signed release names is the one handed on to install', async () => {
  const signer = testSigner();
  const run = await attempt(signer, await release(signer, '1.1.50'), 'the app');
  assert.equal(await run.outcome, run.file);
  assert.ok(existsSync(run.file));
});

test('a downloaded app update that is not the file the release signed is refused and deleted', async () => {
  const signer = testSigner();
  const run = await attempt(signer, await release(signer, '1.1.50'), 'tampered');
  await assert.rejects(run.outcome, new RegExp(`${ZIP} does not match release 1\\.1\\.60`));
  assert.ok(!existsSync(run.file));
});

test('a file that is not the app the release describes is refused and deleted', async () => {
  const signer = testSigner();
  const run = await attempt(signer, await release(signer, '1.1.50', 'other.zip'), 'the app');
  await assert.rejects(run.outcome, /the release's app is other\.zip/);
  assert.ok(!existsSync(run.file));
});

for (const [what, version] of [
  ['older than', '1.1.41'],
  ['the same as', '1.1.42'],
] as const) {
  test(`a newer release whose app is ${what} the running one is refused before anything is downloaded`, async () => {
    const signer = testSigner();
    const run = await attempt(signer, await release(signer, version), 'the app');
    await assert.rejects(run.outcome, /is not newer than the running 1\.1\.42/);
    assert.equal(run.downloads(), 0);
  });
}

test('a version the release did not sign is refused before anything is downloaded', async () => {
  const signer = testSigner();
  const claimed = { ...(await release(signer, '1.1.38')), ...buffers(carrying('9.9.9')) };
  const run = await attempt(signer, claimed, 'the app');
  await assert.rejects(run.outcome, new RegExp(`${APP_DESCRIPTION} does not match release`));
  assert.equal(run.downloads(), 0);
});

test('a release signed by any other key is refused before anything is downloaded', async () => {
  const run = await attempt(testSigner(), await release(testSigner(), '1.1.50'), 'the app');
  await assert.rejects(run.outcome, /not signed by the Patch release key/);
  assert.equal(run.downloads(), 0);
});

test('a server with no release.json, or no signature for it, gives no app update', async () => {
  const signer = testSigner();
  const signed = await release(signer, '1.1.50');
  const none = await attempt(signer, {}, 'the app');
  await assert.rejects(none.outcome, /answered 404 for release\.json.*cannot be verified/);
  const unsigned = await attempt(signer, { 'release.json': signed['release.json']! }, 'the app');
  await assert.rejects(unsigned.outcome, /answered 404 for release\.json\.sig/);
  assert.equal(none.downloads() + unsigned.downloads(), 0);
});

test('from the project’s own releases only one signed as stable is taken', async () => {
  const signer = testSigner();
  const stable = await release(signer, '1.1.50', ZIP, true);
  const taken = await attempt(signer, stable, 'the app', '1.1.42', PROJECT_FEED);
  assert.equal(await taken.outcome, taken.file);
  const dev = await release(signer, '1.1.50');
  const refused = await attempt(signer, dev, 'the app', '1.1.42', PROJECT_FEED);
  await assert.rejects(refused.outcome, /1\.1\.60 is not signed as stable/);
  assert.equal(refused.downloads(), 0);
});
