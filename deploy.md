# Releasing Patch

Open a PR; when its tests pass it is merged, and the merge is the release.
`main` is protected: no direct pushes, and the `tests` check must be green.

0. **Tests** (`.github/workflows/test.yml`) split the gate (`scripts/verify.mjs`)
   across runners; `scripts/ci-plan.mjs` decides the slices. A PR runs the
   cheap layers plus the unit, contract and integration suites of the packages
   its diff can reach (all of them if it touches anything outside the packages
   but docs), and is merged, rebased onto main, as soon as that is green.
   There is no merge queue. Every push to `main` runs the whole gate: every
   package, plus the slow layers no PR waits on: the browser layer in four
   shards and the desktop app's first run on a Mac. Main's runs queue, and only
   the newest waiting push is kept, so one run covers everything merged while
   the last one ran; a commit skipped that way is superseded and not released.
   A red main stops releases, not merges, until a fix lands.
   Merging and failures are handled outside the repository, by a GitHub App the
   maintainer installs on the repo: it merges an eligible PR (the maintainer's
   own, not a draft, into `main`) once every check on it has passed, and sends
   a failed PR check, a refused merge, a red run on `main` or a new issue to
   the maintainer's own agents to fix. A fork or a self-hosted copy needs its
   own equivalent, or merges by hand; nothing in `.github/` merges anything.
1. **GitHub Actions** (`.github/workflows/release.yml`) starts when a test run on
   main finishes green and builds that commit, so a release never waits on tests
   and is never for an untested commit; releases are one at a time, and those
   that queue meanwhile collapse into one for the newest tested commit: the
   server and web release, the Linux and macOS hosts, the signed and notarised
   desktop app, the APK and the phone's over-the-air update. When all of it
   builds, one job signs the lot with the project release key and publishes it
   as the prerelease `dev-<version>` (spec/11 § Release verification). That job
   is the only one that can write to the repository or see the release keys,
   and it installs no dependencies.
2. **Each server** follows a channel and checks GitHub every two minutes
   (`packages/server/src/release-mirror.ts`), authenticated with
   `PATCH_GITHUB_TOKEN` (a token with read access to public repositories;
   without one GitHub allows 60 requests an hour per address and the server logs
   an error at startup). An unchanged release list answers 304 and costs nothing. A new release is mirrored into the
   server's `downloads/`, and the server installs its own part of it
   (`self-update.ts`): the release's installer runs as a transient systemd unit,
   swaps `current`, restarts the server and waits for `/api/healthz`.
   Up is not open: it then signs in as a local credential and loads `/app/` in
   a real headless browser through every entrance clients use —
   `PATCH_PUBLIC_URL` plus any further ones in `PATCH_OPEN_CHECK_URLS` (comma
   separated, e.g. a tailnet-only address) — and waits for `#root` to mount
   (`packages/server/release/open-check.mjs`). If an entrance stays blank the
   installer puts the previous release back, writes `rejected-release.json` in
   the home, and fails; the server then refuses to reinstall that release
   (logged as an error until a newer one arrives or the file is deleted). A
   check that cannot run (no entrance, no browser) is reported loudly and rolls
   nothing back.
3. **Hosts, the desktop app and the phone** update from their server, as they
   always have: a host is told to update as it reconnects, the desktop app
   checks the feed, and the phone checks `/api/mobile/updates` for its signed
   over-the-air update — or, when a release needs a new APK, gets one push
   and installs it in place (spec/11 § Mobile updates).

A merge reaches every device in roughly the build time (~25 min) plus two,
or longer when main's previous test run is still going.

## Channels

```sh
patch-server channel dev       # every build of main
patch-server channel stable    # only promoted releases (the default)
patch-server channel off       # follow nothing
```

To mark a dev build stable — the same files, re-published, no rebuild:

```sh
node scripts/promote.mjs 1.1.42    # or no argument for the newest dev build
```

A stable release also carries fixed-name copies the website links to through
`https://github.com/patch-hq/patch/releases/latest/download/<name>`:
`Patch-mac-arm64.zip`, `Patch-mac-arm64.dmg`, `Patch-linux-x86_64.AppImage`,
`Patch-android.apk` and `install.sh`. A release missing one, or missing
`release.json` or `release.json.sig`, is not promoted. The signature made for
the dev build covers the stable release too, because the files are the same.

To rehearse a change to the release itself: `gh workflow run release.yml --ref <branch> -f rehearsal=true`.
It builds, signs with the real keys and verifies as a release does, keeps the signed manifests as the run's `rehearsal-signed` artifact, and publishes and deploys nothing.
Adding `-f without_mac=true` skips the Mac job in a rehearsal; a release cannot skip it.

Versions are `<major>.<minor>.<commit count>` (`scripts/version.mjs`); bump
`version` in the root `package.json` for a new headline number.

## Where to look

| Question                      | Look at                                                                     |
| ----------------------------- | --------------------------------------------------------------------------- |
| Did it build?                 | `gh run list -R patch-hq/patch`                                             |
| Is it published?              | `gh release list -R patch-hq/patch`                                         |
| Did my server pick it up?     | `release mirror` / `self-update` lines in `~/.patch-server/logs/server.log` |
| Did the install work?         | `journalctl --user -u patch-server-update-*`                                |
| What is each surface running? | Settings → Updates                                                          |

## Pushing

Every push is public. The pre-push hook (`scripts/push-guard.mjs`) refuses
anything secret-shaped in the files a push changes.

## Secrets

The release workflow's secrets are listed at the top of `release.yml`. Copies of
every signing key are in the operator's password manager; losing the Android
keystore or the release signing key (`PATCH_RELEASE_SIGNING_KEY`, whose public
half is `release/patch-release.pub`) means every installed copy refuses
updates.

## The server install

The server runs from an installed **release**, never from a git checkout.
Everything live is in `~/.patch-server`:

| Path                  | What                                                             |
| --------------------- | ---------------------------------------------------------------- |
| `versions/<release>/` | the current release and the two before it, for a hand rollback   |
| `current`             | → the running release; the unit runs `current/patch-server`      |
| `data/`               | the server's state, including `release-channel`                  |
| `downloads/`          | the update channel: host artifacts, APK, desktop feed            |
| `updates/`            | the release the server last unpacked to install                  |
| `server.env`          | config + secrets (the unit's `EnvironmentFile`)                  |
| `keys/`               | the keys that lock `data/`, on a machine with no key store       |
| `logs/server.log`     | the server's output; `.1` and `.2` are earlier, rotated at 20 MB |

The port is held by a `patch-server.socket` unit, not by the server: a release
restarts only `patch-server.service`, and requests that arrive meanwhile wait in
the socket's queue for the new process (no 502 from Caddy). Only an install that
changes where the server listens restarts the socket, and the first install
after upgrading from a server that held its own port has one short gap.

A server's account is made on the server's own machine, never over the network:
`patch-server pair` makes it the first time it is run and prints the code that
links the first device. A server run from the container image
(`packages/server/Dockerfile`) has no launcher, so run the same script inside
the container:

```sh
docker exec -it <container> node dist/scripts/pair.js
```

To roll back by hand, set the channel to `off` (or the next mirror check
reinstalls the newer release), point `current` at an older release and restart:

```sh
patch-server channel off
ln -sfn ~/.patch-server/versions/<release> ~/.patch-server/current
systemctl --user restart patch-server
```

A release from before the sealed secrets store (`data/server-secrets.json`)
cannot be rolled back to once a later release has started again after sealing
(and, where the Linux installer runs the service, passed its open check): the
plain secrets it reads are gone by then, and it fails at start on the missing
account key.
