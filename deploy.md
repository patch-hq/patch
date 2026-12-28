# Releasing Patch

Open a PR; when its tests pass it is merged, and the merge is the release.
`main` is protected: no direct pushes, and the `tests` check must be green.

0. **Tests** (`.github/workflows/test.yml`) split the gate (`scripts/verify.mjs`)
   across runners; `scripts/ci-plan.mjs` decides the slices. A PR runs the
   cheap layers plus the unit, contract and integration tests its diff can
   affect (`scripts/affected-tests.mjs` follows the imports; a change to what
   every test runs on, such as the lockfile, runs them all), and is merged, rebased onto main, as soon as that is green: no
   other run is needed. Pull requests share 12 of the account's 20 runners and
   take turns on them (`PR_LANES`), so a release never waits behind them all.
   To run the browser layer on a branch before it merges,
   `gh workflow run test.yml --ref <branch>` runs that layer alone (`-f
scope=all` runs everything); `desktop-first-run.yml` runs the desktop app's
   first run the same way, once GitHub has a Mac free.
   There is no merge queue. Every push to `main` runs the whole gate, inside
   its release run (step 1): every package and the browser layer. The desktop
   app's first run on a Mac is part of the Mac app's own run. Main's runs queue, and only the newest waiting
   push is kept, so one run covers everything merged while the last one ran; a
   commit skipped that way is superseded and not released.
   A red main stops releases, not merges, until a fix lands.
   Merging and failures are handled outside the repository, by a GitHub App the
   maintainer installs on the repo: it merges an eligible PR (the maintainer's
   own, not a draft, into `main`) once every check on it has passed, and sends
   a failed PR check, a refused merge, a red run on `main` or a new issue to
   the maintainer's own agents to fix. A fork or a self-hosted copy needs its
   own equivalent, or merges by hand; nothing in `.github/` merges anything.
1. **GitHub Actions** (`.github/workflows/release.yml`) starts on each push to
   main and runs that commit's tests (test.yml) and its builds side by side, so
   a release does not wait for the tests to finish before building, and is never
   published or deployed until they pass, nor signed with the release key; releases are one at a time,
   and those that queue meanwhile collapse into one for the newest commit: the
   server and web release, the Linux and macOS hosts, the Linux desktop app, the
   APK and the phone's over-the-air update. When all of it
   builds, one job signs the lot with the project release key and publishes it
   as the prerelease `dev-<version>` (spec/11 § Release verification), onto
   the tag `.github/workflows/tag.yml` pushed as the commit landed. That job
   is the only one that can write to the repository or see the release keys,
   and it installs no dependencies.
   The Mac app follows. When something inside it changed, the release goes out
   carrying the last one and `.github/workflows/mac-app.yml` builds, signs,
   notarises and checks the new one, waits for the release to be out, and puts the
   app into the newest release (spec/11 § Release verification). One runs at a time
   and only the newest waiting is kept. Its publishing job is the one other that can
   write to the repository. If it fails, the release stands and the app stays on the
   last build: `gh run rerun <run> --failed`, or the next merge that touches the app.
2. **Each server** follows a channel and checks GitHub every two minutes
   (`packages/server/src/release-mirror.ts`), authenticated with
   `PATCH_GITHUB_TOKEN` (a token with read access to public repositories;
   without one GitHub allows 60 requests an hour per address and the server logs
   an error at startup). An unchanged release list answers 304 and costs nothing. A new release is mirrored into the
   server's `downloads/`, and the server installs its own part of it
   (`self-update.ts`): it checks the tarball against its published checksum and
   that it unpacks to the release mirrored, and only then does the release's
   installer run as a transient systemd unit
   (`systemd-run --wait`, output in `logs/update.log`). It first runs the new
   release's `patch-server check` on the unpacked copy: the release loads, its
   config is accepted, and every database's schema is one it can open or
   upgrade. Only then does it swap `current`, restart the server and report
   whether `/api/healthz` answers. If the check fails nothing has moved: the
   server tells Settings → Updates "Update failed" with the reason and does not
   try that release again until a newer one is mirrored, the server restarts, or
   Update everything is pressed.
3. **Hosts, the desktop app and the phone** update from their server, as they
   always have: a host is told to update as it reconnects, the desktop app
   checks the feed, and the phone checks `/api/mobile/updates` for its signed
   over-the-air update — or, when a release needs a new APK, gets one push
   and installs it in place (spec/11 § Mobile updates).

A merge reaches every device in roughly the longer of main's tests and the
build (~25 min) plus signing and two, or longer when main's previous release is
still going.

The Mac jobs run on GitHub's `macos-15` runners. The repository variable
`MAC_RUNNER` names a self-hosted runner label to use instead, for runs on `main`
only; delete it to go back. The jobs install Patch and a login service, so that
runner must be a throwaway VM, and while the variable is set a release waits for
it: nothing falls back to GitHub's. A release has Mac jobs to run side by side
(one release's host beside the last one's app, which takes longer), so
give the label two runners. A pull request can edit its own copy of a
workflow to ask for that label, so the runner itself must refuse any job whose
ref is not `main` before its first step (`ACTIONS_RUNNER_HOOK_JOB_STARTED`).

## Channels

```sh
patch-server channel dev       # every build of main
patch-server channel stable    # only promoted releases (the default)
patch-server channel off       # follow nothing
```

To mark a dev build stable — the same files, published again and signed as stable, no rebuild:

```sh
v=1.1.42 api=repos/patch-hq/patch/git
gh api $api/refs -f ref=refs/tags/v$v -f sha="$(gh api $api/ref/tags/dev-$v --jq .object.sha)"
gh workflow run promote.yml -R patch-hq/patch -f version=$v
```

Then approve the run: it waits for the `stable` environment's reviewer. The tag is
made here because GitHub does not let a workflow tag a commit whose workflow files
differ from main's. If the run fails, start it again; the tag stays.

A build whose own Mac app has not landed yet is not promoted.

A stable release also carries fixed-name copies the website links to through
`https://github.com/patch-hq/patch/releases/latest/download/<name>`:
`Patch-mac-arm64.zip`, `Patch-mac-arm64.dmg`, `Patch-linux-x86_64.AppImage`,
`Patch-android.apk` and `install.sh`. A release missing one, or whose signature
does not verify, is not promoted.

To try a change to the release itself: `gh workflow run release.yml --ref <branch>`.
It builds everything and runs the tests and the update proof. Only main signs, so the signing jobs first run when the change merges.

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

The release workflow's secrets are listed at the top of `release.yml`. Each is held
in a GitHub environment (`release`, `stable`, `relay`, `ios`) whose deployment rule is the
`main` branch alone (`stable` holds a second copy of `PATCH_RELEASE_SIGNING_KEY`, and
also needs its reviewer's approval): `gh secret set <NAME> --env <environment>`, never without
`--env`, because a workflow on any pushed branch can read a repository secret.
Copies of
every signing key are in the operator's password manager; losing the Android
keystore or the release signing key (`PATCH_RELEASE_SIGNING_KEY`, whose public
half is `release/patch-release.pub`) means every installed copy refuses
updates.

## The server install

The server runs from an installed **release**, never from a git checkout.
Everything live is in `~/.patch-server`:

| Path                  | What                                                                                          |
| --------------------- | --------------------------------------------------------------------------------------------- |
| `versions/<release>/` | the current release and the one it replaced, which the old server runs from until the restart |
| `current`             | → the running release; the unit runs `current/patch-server`                                   |
| `data/`               | the server's state, including `release-channel`                                               |
| `downloads/`          | the update channel: host artifacts, APK, desktop feed                                         |
| `updates/`            | the release the server last unpacked to install                                               |
| `server.env`          | config + secrets (the unit's `EnvironmentFile`)                                               |
| `keys/`               | the keys that lock `data/`, on a machine with no key store                                    |
| `logs/server.log`     | the server's output; `.1` and `.2` are earlier, rotated at 20 MB                              |
| `logs/update.log`     | what installs the server started for itself said                                              |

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

## Going back past the sealed secrets release

The release that added the sealed secrets store (`data/server-secrets.json`,
protocol 21) keeps every plain secret file beside the sealed one, so the release
before it can be put back by hand on the same data. The order matters: the server
first, then each computer.

What the older release does not know about:

- A restricted job is skipped, not run: its file stays, and it returns,
  restricted, when the server goes forward again.
- A restricted subscription WOULD run with no restriction. Delete them first (below).
- New settings are ignored.

On the server (for a system service, as root: put `sudo` before `patch-server`
and use `/var/lib/patch-server` and `systemctl` without `--user`):

```sh
home=~/.patch-server
patch-server channel off                       # or the next check installs the newer release again
systemctl --user stop patch-server
grep -l '"restricted": *true' "$home"/data/accounts/*/subscriptions/*.json   # lists them; delete each one
mv "$home/downloads" "$home/downloads.newer"   # or phones and apps update to the newer build again
mkdir "$home/downloads"
ls "$home/versions"                            # the previous release is the other folder
ln -sfn "$home/versions/<previous>" "$home/current"
systemctl --user restart patch-server
curl -s http://127.0.0.1:3970/api/healthz      # reports the previous commit
```

If the previous folder has gone (a second update has happened since), download
`patch-server.tar.gz` and its `.sha256` from that GitHub release, check the hash,
unpack it and run its `install --home "$home"` (add `--system --user patch` for a
system service).

On each computer that already updated (it refuses a server older than itself, and
keeps no older build of its own), install the host from the same GitHub release
as the server, as the user the host runs as:

```sh
v=<previous version> t=<linux-x64|linux-arm64|darwin-arm64>
cd "$(mktemp -d)"
base="https://github.com/patch-hq/patch/releases/download/<tag>"
curl -fsSLO "$base/patch-host-$v-$t.tar.gz" -O "$base/host-latest-$t.json"
sha=$(grep -m1 '"sha256"' "host-latest-$t.json" | cut -d'"' -f4)
echo "$sha  patch-host-$v-$t.tar.gz" | sha256sum -c   # on a Mac: shasum -a 256 -c. Stop if it fails
tar -xzf "patch-host-$v-$t.tar.gz"
./patch-host-$v-$t/install                     # keeps the server address and pairing
```

Do not press Update in Settings, and add computers only with the steps above,
while the server is back. A desktop app that says the server is too old needs the
previous app installed.

**The phone does not stay back on its own.** It updates over the air from the
server, so once the server has moved forward the phone runs a build that refuses
an older server. Installing the previous APK over it is not enough, because the
downloaded update stays in the app's storage: uninstall Patch (or clear its
storage), install the previous release's APK and pair it again.

To go forward again, run `patch-server channel <stable|dev>`.

### One computer back, server not

A computer that goes back on its own (by hand, or because its update failed)
while the server stays on the newer release is not sent sign-ins, so its chats
cannot sign in; Settings says so. Update it again. To keep it on the older
version, take its id out of the list the server keeps:

```sh
systemctl --user stop patch-server
# remove the computer's id from "heldHosts"
nano ~/.patch-server/data/accounts/*/settings-state.json
systemctl --user start patch-server
```

## A server that dies at start

Updates only go forward, and a release is checked before the server switches to it. The check cannot know everything (a port another program has taken, a migration that fails on real data), so a server can be down after an update. It cannot fetch its own fix; get the fixed release by hand, verify it, and run its installer. The installer checks the release, replaces what `current` points at and restarts the unit. Paste the block below into a terminal as the user the server runs as. For a system service (set up by `install.sh`), open a root shell first (`sudo -i`) and change the first line to `home=/var/lib/patch-server flags='--system --user patch'`; the install keeps the public URL and HTTPS setup it already has. It takes the newest release of the channel the server follows (`data/release-channel`), chosen as the server's own mirror chooses it. It stops at the first failure, with nothing installed, and leaves your shell open: a download that fails its hash, a release list it cannot read, an unreadable or unknown channel, or no release newer than the one in `current` yet (then wait for the fix).

<!-- recover:start -->

```sh
(
set -eu
home=~/.patch-server flags=
node=$home/node/bin/node
# For a system service this runs as root, so the Node in the home is used only when root put it there.
[ -x "$node" ] && { [ -z "$flags" ] || { [ -O "$home/node" ] && [ -O "$node" ]; }; } ||
  node=$(command -v node) || { echo "no Node to run this with: install Node 22.13 or newer, then paste it again" >&2; exit 1; }
cd "$(mktemp -d)"
curl -fsS 'https://api.github.com/repos/patch-hq/patch/releases?per_page=30' -o releases.json
tag=$("$node" -e '
  const fs = require("fs"), [home, list] = process.argv.slice(1);
  const key = (v) => v.replace(/^(dev-|v)/, "").split(".").map((x) => String(parseInt(x)).padStart(9, "0")).join(".");
  let chan = "stable";
  try { chan = fs.readFileSync(`${home}/data/release-channel`, "utf8").trim(); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (chan !== "stable" && chan !== "dev") throw new Error(`the channel is "${chan}": choose the release by hand`);
  const cur = JSON.parse(fs.readFileSync(`${home}/current/build-info.json`, "utf8")).version;
  const live = JSON.parse(fs.readFileSync(list, "utf8")).filter((r) => !r.draft && r.published_at && (chan === "dev" || !r.prerelease));
  const top = live.sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))[0];
  if (!top || key(top.tag_name) <= key(cur)) throw new Error(`no ${chan} release newer than ${cur} yet`);
  console.log(top.tag_name)' "$home" releases.json)
base=https://github.com/patch-hq/patch/releases/download/$tag
curl -fsSLO "$base/patch-server.tar.gz" -O "$base/patch-server.tar.gz.sha256"
sha256sum -c patch-server.tar.gz.sha256
tar -xzf patch-server.tar.gz
./patch-server-*/install --home "$home" $flags
)
```

<!-- recover:end -->
