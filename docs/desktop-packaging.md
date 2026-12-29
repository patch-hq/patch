# Desktop packaging notes

Implementation notes for the Electron shell, kept out of `spec/` because they name
code, scripts and tool output. The spec states the behaviour; this states how it is
achieved on this host.

## Code signing

Releases are signed with a Developer ID Application certificate in the release
workflow (`CSC_NAME`) and notarised (`scripts/notarize.cjs`).

The app's entitlements do not include
`com.apple.security.cs.disable-library-validation`: hardened runtime then requires
every library the app maps to share its Team ID, which a Developer ID signature
supplies. A self-signed certificate has no Team ID, and an app signed with one
crashes at launch with `Library not loaded: @rpath/Electron Framework.framework/…
different Team IDs`, so `dist.cjs` refuses such a signature.

Why signing is mandatory. Squirrel.Mac refuses to apply an update to an
adhoc-signed app (`code has no resources but signature indicates they must be
present`), and requires an update to satisfy the installed app's designated
requirement (same bundle id, same team).

## Hardening

- `scripts/electron-policy.cjs` holds the fuse table and the supported-major rule.
  `dist.cjs` checks the Electron major before building, and after packaging reads
  the fuses back, checks `ElectronAsarIntegrity` is in `Info.plist` and that no
  `disable-library-validation` was signed in.
- `scripts/after-pack.cjs` flips the fuses before signing, and signs
  `Contents/Resources/node/bin/node` with `build/entitlements.node.plist` under its
  own identifier. electron-builder is told not to sign over it (`mac.signIgnore`).
- The release workflow loads every `.node` addon in the signed app with that Node,
  which is hardened and library-validating, so an addon signed by someone else
  fails the release.
- `RunAsNode` is off, so the local server and its launchd agent run on the carried
  Node (`stage-resources.cjs` copies the version `fetch-vendor.mjs` pins). An agent
  plist written by an older app still names the app's binary; the app rewrites it
  at its first launch after updating.
- The shipped app refuses the Node inspector (by fuse) and every switch but its own, a
  debugging port included, and ignores the variables tests set (`src/shipped-app.ts`).
  `scripts/smoke-refuses-debugging.mjs` checks this on the app as built. Tests that drive the app use `scripts/inspectable-copy.cjs`: a
  temporary copy with the inspector fuse on, started with `--inspect=0`. An app run
  from source can always be debugged.
- `latest-mac.yml` carries `minimumSystemVersion: '22.0.0'` (Darwin 22 is
  macOS 13; electron-updater compares it with `os.release()`).

## Runtime invariants (caught by the integration smoke)

`scripts/smoke-integration.cjs` (`pnpm --filter @patch/desktop smoke:integration`) drives the real desktop-shell entry point on a live Electron runtime. The invariants that must hold:

- `createMainWindow()` owns the singleton. The factory must assign the module `mainWindow` itself. If it only returns the window, `getMainWindow()` stays null and every guarded site (`if (!mainWindow) mainWindow = createMainWindow()` — notification click, ⌃⇧Space call, `raiseMainWindow`, tray "Open Patch") spawns a second, orphaned main window.
- The menu-bar heartbeat gate is driven from imperative call sites rather than window events. `BrowserWindow.hide()` is unreliable on macOS — it genuinely hides the window yet the `'hide'` event frequently does not fire. So `patch:menubar-visibility` is sent from `showTrayPopover` (true) / `hideTrayPopover` (false), not `win.on('show'/'hide')`. Otherwise the dropdown closes but the renderer keeps beating `surface.heartbeat` forever.
- An update installs itself, and the install must actually quit. `update-downloaded` calls `installUpdate()` unconditionally — there is no "restart to install" prompt, because Patch deploys ~20x a day and the answer was always yes. That makes the `app.isQuitting` rule load-bearing rather than incidental: `quitAndInstall` closes every window and then quits, and the main window's `close` handler cancels any close it hasn't been told is a real quit, so without the flag ~20 prompts a day become ~20 silent app deaths on the old build. One wrapper (`quitAndInstallNow`, `updater.ts`) sets the flag, force-relaunches, and hands a refusal to the version panel.
- Main→renderer "start" IPC must be readiness-gated (`sendWhenReady`). A freshly created window's `loadURL` is async; a synchronous `webContents.send` right after creation is dropped because the renderer hasn't registered its listeners. The voice-note overlay is lazily created, so the first ⌃Space press would open the overlay without starting recording. Sends defer to `did-finish-load` while loading.

## Where the Mac app runs from

`app-location.ts` holds the rules; `scripts/smoke-app-location.mjs` checks them on the notarised build in the release workflow.

- The move offer is the first screen of the setup window (`setup.html#move`), not a native dialog, so the release smoke can click it over CDP. "Move" calls `app.moveToApplicationsFolder()`, which quits and relaunches the moved copy through Launch Services.
- `app.setLoginItemSettings` on macOS 13+ registers `SMAppService.mainApp`, and Background Task Management keeps the bundle URL it was registered from. Registering again while the item is enabled does not repoint it, so an app moved after registering kept opening the old path (seen: `~/Downloads/Patch.app`). The shell records the path in `login-item.json` beside its data and unregisters then registers when the running bundle differs. `sudo sfltool dumpbtm` shows what macOS holds.
- A quiet instance (the first-run e2e) neither asks to move nor touches login items, which is why the move and login-item checks live in the release smoke on a disposable runner.

## Changing the app id breaks every installed Mac

ShipIt unpacks an update and looks for a bundle whose identifier matches the running
app. After the 2026-10-09 rename (`com.tomchambers.patch` → `io.github.tomchambers2.patch`)
a Mac still running the old id downloads the new zip fine, then fails with
`Could not locate update bundle for com.tomchambers.patch within …ShipIt/update.…`,
and the Update button does nothing. The old binary cannot be fixed from here: that Mac
needs one manual reinstall of the new build (`pnpm --filter @patch/desktop install:app`
after a `dist`, or copy the zip's `Patch.app` into /Applications). `src/app-id.test.ts`
pins the id so it cannot change again by accident.

### The move to `dev.patchhq.app` (before the public launch)

The id moved from `io.github.tomchambers2.patch` to the product id `dev.patchhq.app`
everywhere it is derived: electron-builder `appId`, the Mac bundle check in
`mac-app.yml`, the Android `applicationId`/namespace/Kotlin package, the iOS bundle id
and the Maestro flows. Neither the host (`dev.patch.host`, launchd
`io.github.patch-hq.host`) nor keychain/service names carried the old id, so they are
unchanged. The update feeds are unchanged; they are keyed by repository and channel, not by id.

Existing installs (Tom's machines, test Macs, the phone) cannot update across the change:

- Mac: the old app downloads the new zip and ShipIt fails. The updater now reports
  "this Patch is an older app id and cannot update itself; install the latest Patch from
  the download page once" instead of Squirrel's text. That wording only reaches a Mac if it
  is in the old-id build, so cut one last release under the old id with just the
  `conciseReason` change (`updater.ts`) cherry-picked, before releasing the rename. Each Mac
  then needs one manual install of the new build (`pnpm --filter @patch/desktop install:app`, or
  drop the zip's `Patch.app` into /Applications) and to delete the old `Patch.app`.
- Android: a package rename is a new app. The in-app installer hands the new APK to Android,
  which installs it beside the old one rather than over it. Open the new app, sign in again,
  then uninstall the old one. FCM for the new package is a separate Firebase app
  (`1:236103167818:android:fc7dd87b382daeb9285bb3`), already in `google-services.json`
  beside the old clients so a build from either side of the change still registers.
- iOS: nothing is published under the old id.
