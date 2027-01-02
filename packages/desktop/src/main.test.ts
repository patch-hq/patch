// What the Electron main bundle must keep wiring. Electron does not boot under
// node:test, so these read main.ts and updater-controller.ts; the wiring that
// scripts/smoke-integration.cjs drives in a real Electron is checked there, and
// the decisions themselves are tested beside their modules.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALLOWED_PERMISSIONS, decidePermission } from './permissions';

const here = __dirname;

test('main.ts hardens every <webview> and sends a popup from one back as a web tab', () => {
  const src = readFileSync(join(here, 'main.ts'), 'utf8');
  const body = src.slice(
    src.indexOf('function attachWindowLinkPolicy'),
    src.indexOf('// Windows opened via `openChildWindow`'),
  );
  assert.match(
    body,
    /on\('will-attach-webview'.*guardWebview\(webPreferences, params, AGENT_PROFILE_PARTITION\)/s,
  );
  assert.match(
    body,
    /on\('did-attach-webview'.*guest\.setWindowOpenHandler.*openWebTab\(win, url\).*action: 'deny'/s,
  );
  assert.match(src, /win\.webContents\.send\('patch:open-web-tab'/);
  // Both windows that can host a web tab enable the tag; no other window gets it.
  assert.equal((src.match(/webviewTag: true/g) || []).length, 2);
});

test('context-menu handler stands down while the web app shows its own context menu', () => {
  // Regression: "patch right click copy from context menu does not work". The
  // web ContextMenu (message actions: Copy, Quote, ...) opens on the DOM
  // contextmenu event, but Electron's native 'context-menu' event fires anyway
  // and its Cut/Copy/Paste menu covered the app's one.
  const src = readFileSync(join(here, 'main.ts'), 'utf8');
  const body = src.slice(
    src.indexOf('function attachWindowLinkPolicy'),
    src.indexOf('// Windows opened via `openChildWindow`'),
  );
  assert.match(body, /querySelector\(['"]\.context-menu['"]\)/);
  const menuIndex = body.indexOf("webContents.on('context-menu'");
  assert.ok(body.indexOf('.context-menu', menuIndex) < body.indexOf('.popup(', menuIndex));
});

test('bootstrap wires the permission gate onto session.defaultSession', () => {
  // Regression: the renderer's voice-note/voice-call getUserMedia({audio}) calls
  // were denied because Electron refuses the `media` permission unless the main
  // process approves it — no handler was registered, so the mic never opened and
  // voice did nothing on the desktop app. bootstrap must wire the gate, and onto
  // the DEFAULT session: a handler registered on any other session leaves the
  // renderer running under Electron's own defaults. Decision logic is
  // unit-tested in permissions.test.ts; here we assert the wiring + import.
  const src = readFileSync(join(here, 'main.ts'), 'utf8');
  assert.match(src, /import \{ configurePermissions, .* \} from ['"]\.\/permissions['"]/);
  assert.match(src, /configurePermissions\(session\.defaultSession, SERVER_URL\)/);
});

test('bootstrap gives every session its rule before any session can exist', () => {
  // What the rule does in a real Electron: packages/host/test/app-browser.test.ts.
  const src = readFileSync(join(here, 'main.ts'), 'utf8');
  const body = src.slice(src.indexOf('export function bootstrap'));
  const guard = body.indexOf('\n  guardEverySession(app);');
  assert.ok(guard > 0 && guard < body.indexOf('app.whenReady()'));
});

test('the gate wired onto the default session grants the clipboard write', () => {
  // Regression (as end-to-end as this gets without booting Electron): the
  // code-block copy control and Copy report call navigator.clipboard.writeText(),
  // which Chromium gates on `clipboard-sanitized-write`. Registering the mic
  // handler above replaced Electron's own defaults, and the set it granted did
  // not include the clipboard, so every copy in the packaged app failed while
  // the same code worked in a browser. The set bootstrap configures the default
  // session with must carry it for the app's origin — and must still refuse a
  // clipboard READ.
  assert.ok(ALLOWED_PERMISSIONS.includes('clipboard-sanitized-write'));
  assert.ok(!ALLOWED_PERMISSIONS.includes('clipboard-read'));
  const app = 'https://patch.tomchambers.me';
  assert.equal(decidePermission('clipboard-sanitized-write', `${app}/app/`, app), true);
  assert.equal(decidePermission('clipboard-read', `${app}/app/`, app), false);
});

test('a failed send keeps the typed text/decision for retry, and a successful one shows Sent', () => {
  const src = readFileSync(join(here, 'main.ts'), 'utf8');
  const body = src.slice(
    src.indexOf('function dispatchNotificationAction'),
    src.indexOf('function registerIpc'),
  );
  assert.match(body, /'Sent'/);
  assert.match(body, /'Not sent — tap to retry'/);
  assert.match(body, /retry:\s*\{\s*chatId/);
});

test('routeUrl carries a query string on the routePath itself without corrupting it', () => {
  // spec/14 § New windows: openChildWindow('/chats/<id>?sidebar=hidden') must
  // reach the SPA with `sidebar=hidden` intact. The WHATWG `pathname` setter
  // percent-encodes a literal '?', so routeUrl must split it off first.
  const src = readFileSync(join(here, 'main.ts'), 'utf8');
  const body = src.slice(src.indexOf('function routeUrl'), src.indexOf('function menubarUrl'));
  assert.match(body, /routePath\.split\(['"]\?['"]\)/);
  assert.doesNotMatch(
    body,
    /u\.pathname = `\$\{baseDir\}\/\$\{routePath\}`/,
    'must not assign the raw (possibly query-bearing) routePath straight into pathname',
  );
});

test('every BrowserWindow disables backgroundThrottling (hidden windows must still auto-reload)', () => {
  // Regression: Electron's default (backgroundThrottling: true) throttles a
  // renderer's timers once its window is hidden or unfocused. This app hides
  // rather than closes on Cmd+W, and day-to-day use goes through the tray
  // popover, so the main window sits hidden/unfocused most of the time. That
  // throttling delayed the WS reconnect backoff (api/ws.ts) driving
  // liveUpdate.ts's post-deploy auto-reload, leaving a hidden window on a
  // stale bundle indefinitely — reported by the user needing a manual Cmd+R after
  // a deploy. A call open in a hidden or minimised window needs the same (spec/07
  // § A call keeps going in the background). Every window that loads the web SPA
  // must opt out.
  const src = readFileSync(join(here, 'main.ts'), 'utf8');
  const factories = [
    ['openChildWindow', 'export function openChildWindow'],
    ['createMainWindow', 'export function createMainWindow'],
    ['createTrayPopover', 'function createTrayPopover'],
    ['createVoiceOverlay', 'function createVoiceOverlay'],
  ] as const;
  for (let i = 0; i < factories.length; i++) {
    const entry = factories[i];
    if (!entry) continue;
    const [name, marker] = entry;
    const start = src.indexOf(marker);
    assert.ok(start >= 0, `${name} not found`);
    const nextMarker = factories[i + 1]?.[1];
    const end = nextMarker ? src.indexOf(nextMarker) : start + 2000;
    const body = src.slice(start, end > start ? end : undefined);
    assert.match(
      body,
      /backgroundThrottling: false/,
      `${name} must set backgroundThrottling: false`,
    );
  }
});

test('the deploy no longer replaces /Applications under the running app (no postdist on `dist`)', () => {
  const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  assert.equal(
    pkg.scripts['postdist'],
    undefined,
    'a postdist hook makes every `pnpm dist` — i.e. every deploy — kill the running shell',
  );
  // The deliberate local install is still reachable, just never automatic.
  assert.match(pkg.scripts['install:app'] ?? '', /install-to-applications/);
});

test('the only install path sets the quit flag first and reports a refusal', () => {
  // quitAndInstall() closes the windows and then quits, but the main window's
  // `close` handler hides instead unless app.isQuitting is set, so the shell
  // would carry on running the old build.
  const main = readFileSync(join(here, 'main.ts'), 'utf8');
  assert.doesNotMatch(main, /quitAndInstall\(/);
  const src = readFileSync(join(here, 'updater-controller.ts'), 'utf8');
  const body = src.slice(src.indexOf('async function restart('));
  const flag = body.indexOf('isQuitting = true');
  const quit = body.indexOf('quitAndInstall(');
  assert.ok(flag > 0 && flag < quit, 'the flag is set before the quit is asked for');
  assert.match(body.slice(quit, quit + 400), /type: 'error'/, 'a refused install must be reported');
});

test('a finished download does NOT install itself', () => {
  // Reinstating an install in the staged handler brings back an app that quits
  // mid-sentence. Installing is reached ONLY from the IPC the Restart button sends.
  const src = readFileSync(join(here, 'updater-controller.ts'), 'utf8');
  const staged = src.slice(
    src.indexOf('const staged = '),
    src.indexOf("if (process.platform === 'darwin') squirrel"),
  );
  assert.doesNotMatch(
    staged,
    /restart\(|quitAndInstall/,
    'a download must stage the update and stop there',
  );
  assert.equal(src.match(/quitAndInstall\(/g)?.length, 1, 'one install path');
});

test('an update lands on the next ordinary quit, and only once the signed release has vouched for it', () => {
  // Ignoring the banner forever is a supported outcome precisely because the
  // update lands on the next ordinary quit. That install is off while a download
  // is unverified and back on, for good, the moment it verifies.
  const src = readFileSync(join(here, 'updater-controller.ts'), 'utf8');
  const off = src.indexOf('autoUpdater.autoInstallOnAppQuit = false');
  const download = src.indexOf('autoUpdater.downloadUpdate()');
  const verified = src.indexOf('}).then(', download);
  const on = src.indexOf('autoUpdater.autoInstallOnAppQuit = true');
  assert.ok(off > 0 && off < download, 'off before every download starts');
  assert.ok(on > verified, 'on only after downloadVerifiedUpdate resolves');
  assert.equal(src.match(/autoInstallOnAppQuit = true/g)?.length, 1);
  assert.equal(src.match(/downloadUpdate\(\)/g)?.length, 1, 'one download path');
  assert.equal(src.match(/squirrel\.checkForUpdates\(\)/g)?.length, 1, 'one hand-over to Squirrel');
});

test('an app that cannot start looks for a newer build before the error box, which stops its network', () => {
  const src = readFileSync(join(here, 'main.ts'), 'utf8');
  const look = src.indexOf('if (await updateInsteadOfStarting(');
  const box = src.indexOf("dialog.showErrorBox('Patch could not start'");
  assert.ok(look > 0 && look < box);
});

// A click on any toast but the latest was dropped when the unreferenced
// Notification was garbage-collected; every shown toast must be held until it
// is clicked or closed.
test('main.ts holds every native toast until click/close', () => {
  const src = readFileSync(join(here, 'main.ts'), 'utf8');
  const fn = src.slice(
    src.indexOf('function showNativeNotification'),
    src.indexOf('function dispatchNotificationAction'),
  );
  assert.match(fn, /liveToasts\.add\(n\)/);
  assert.match(fn, /liveToasts\.delete\(n\)/);
  assert.match(fn, /n\.on\(['"]close['"]/);
});

test('will-quit bounds every stop it waits for, with no other guard on the quit', () => {
  const src = readFileSync(join(here, 'main.ts'), 'utf8');
  const quit = src.slice(src.indexOf("app.on('will-quit'"));
  assert.match(quit, /boundedStop\('the server'/);
  assert.match(quit, /boundedStop\('the host'/);
  assert.doesNotMatch(quit, /launched\s*\.stop\(\)\s*\.catch/);
});
