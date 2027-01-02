# Releasing Patch

Open a PR; when its tests pass it is merged, and the merge is the release.
`main` is protected: no direct pushes, and the `tests` check must be green.

0. **Tests** (`.github/workflows/test.yml`) split the gate (`scripts/verify.mjs`)
   across runners; `scripts/ci-plan.mjs` decides the slices. A PR runs the
   cheap layers plus the unit, contract and integration tests its diff can
   affect (`scripts/affected-tests.mjs` follows the imports; a change to what
   every test runs on, such as the lockfile, runs them all) and the browser tests it adds or
   changes, or that open a file it changes by its path, a few of them three times over to catch one that passes only sometimes. Browser tests that import what it changes run once. It compiles the phone's
   Kotlin and runs its JVM tests and the release lint when the diff can reach them, builds the
   Linux desktop app and checks that it starts and is within its size when the diff changes how
   that app is packaged, and is merged,
   rebased onto main, as soon as that is green: no
   other run is needed. The one exception is a PR whose file main has changed since its checks
   started: GitHub's trial merge of the two goes on a branch, `merge-check/<number>`, and the PR
   is merged once `.github/workflows/merge-check.yml` has compiled it. Pull requests, and the browser runs below, share 16 of the account's 20 runners and
   take turns on them (`PR_LANES`), each job joining the shortest queue, so a release never waits behind them all.
   A pull request splits its tests into smaller shares, on more runners, while those queues are short.
   To run the browser layer on a branch before it merges,
   `gh workflow run test.yml --ref <branch>` runs that layer alone (`-f
scope=all` runs everything); `desktop-first-run.yml` runs the desktop app's
   first run the same way, once GitHub has a Mac free.
   A test runner installs its system packages from copies a run on main saved, so a slow
   Ubuntu mirror cannot hold up a release, and only after checking each against Ubuntu's
   signature (spec/11 § Release verification).
   There is no merge queue. The whole gate, every package and the browser layer, runs on `main`
   about once an hour (`full-tests.yml`, started by `start-full-tests.yml` on the newest commit it has
   not run on; after a merge that is too soon, that job waits for the hour to be up). It stops neither merges nor dev releases, so what a PR's own tests missed can be out on the
   dev channel for up to an hour or so before it is found; the fix goes out like any other
   change. A stable release and the public relay do wait for it. The desktop app's first run on a
   Mac is part of the Mac app's own run.
   Merging and failures are handled outside the repository, by a GitHub App the
   maintainer installs on the repo: it merges an eligible PR (the maintainer's
   own, not a draft, into `main`) once every check on it has passed, and sends
   a failed PR check, a refused merge, a red run on `main` or a new issue to
   the maintainer's own agents to fix. A fork or a self-hosted copy needs its
   own equivalent, or merges by hand; nothing in `.github/` merges anything.
1. **GitHub Actions** (`.github/workflows/release.yml`) starts on each push to
   main and builds that commit. It is never published until the last release has updated to it
   (`update-proof.yml`), and does not wait for the full tests; releases are one at a time,
   and those that queue meanwhile collapse into one for the newest commit (one that lands within six minutes
   of a release starting cancels it and goes at once, `restart-release.yml`): the
   server and web release, the Linux and macOS hosts and
   the phone's over-the-air update. When all of it
   builds, one job signs the lot with the project release key and publishes it
   as the prerelease `dev-<version>` (spec/11 § Release verification), onto
   the tag `.github/workflows/tag.yml` pushed as the commit landed. That job
   is the only one of them that sees a release key, and it installs no dependencies.
   From its start, jobs that hold no key upload the large files to a draft release, the last
   apps first; the signing job compares each with what it signed before making the
   draft visible. The draft of a release that fails stays hidden until the next release
   removes it. The public relay is deployed by `full-tests.yml` when its code
   changed and every test passed, and then tried at its live address in a run of its own
   (`relay-check.yml`).
   The apps, for the Mac, Linux, Android phones and Android TV, follow. When something inside them changed, the
   release goes out carrying the last ones and `.github/workflows/mac-app.yml` builds, signs,
   notarises and checks the new ones, waits for the release to be out, and publishes the
   newest release again with those apps in it, as `dev-<the app's version>-mac` (spec/11 § Release verification). One is built at a time
   and only the newest waiting is kept; the next build starts while the last app is
   being signed and checked. While it is checked, a job that holds no key uploads the
   large files to a draft release, as a release's own does. That job and the publishing one
   can write to the repository. Nothing but these two workflows and `promote.yml` publishes a
   build. If it fails, the release stands and the app stays on the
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

A merge is published once it has built and been signed, and later when main's previous
release is still going. A
changed app follows in its own time (step 1).

A release or Mac app that GitHub failed before any of its steps ran (an action that would not
download, a machine that never came) is run again once, by itself (`rerun-release.yml`). Any
other failure waits for someone to read it.

The Mac jobs run on GitHub's `macos-15` runners. The repository variable
`MAC_RUNNER` names a self-hosted runner label to use instead, for runs on `main`
only; delete it to go back. The jobs install Patch and a login service, so that
runner must be a throwaway VM, and while the variable is set a release waits for
it: nothing falls back to GitHub's. A release has Mac jobs to run side by side
(one release's host beside the last one's app, which takes longer), so
run two. The release's own jobs ask for that label with `-release` after it, and need a
runner that has it. GitHub hands a runner the oldest job that fits, so with one label a
runner meant for a release was often given an app's job. A pull request can edit its own copy of a
workflow to ask for that label, so the runner itself must refuse any job whose
ref is not `main` before its first step (`ACTIONS_RUNNER_HOOK_JOB_STARTED`).

The image those VMs start from may hold a pnpm store, which saves each job most of its
install: `pnpm fetch --ignore-scripts` in a checkout of `main`. Only download into it. The
signing jobs start from the same image, so no package's code may ever have run there.
pnpm checks each package against the lockfile and downloads what the store lacks, so an old
image is only slower.

GitHub keeps 10 GB of caches for the repository and drops the least recently used. The
Android build's three (libraries, compiled Java and Kotlin, compiled C++) are most of it, so
they are saved when native code or a library changes, never with every release.

## Channels

```sh
patch-server channel dev       # every build of main
patch-server channel stable    # only promoted releases (the default)
patch-server channel off       # follow nothing
```

To mark a dev build stable — the same files, published again and signed as stable, no rebuild.
Every test has to have passed on its commit. The hourly run was often on another one, so start
one on the tag, and promote when it is green:

```sh
v=1.1.42 api=repos/patch-hq/patch/git
gh api $api/refs -f ref=refs/tags/v$v -f sha="$(gh api $api/ref/tags/dev-$v --jq .object.sha)"
gh workflow run full-tests.yml -R patch-hq/patch --ref v$v   # and wait for it
gh workflow run promote.yml -R patch-hq/patch -f version=$v
```

Then approve the run: it waits for the `stable` environment's reviewer. By then it has
checked the build, that every test passed on its commit, that the tag is on that commit, that it is newer than the stable
release already out, and the settings under Secrets below. Its page shows the commit, the
digest of what will be signed (the signing job prints the same one), and every change to the
promotion itself since the commit of the last release the stable key signed, or the whole of
it before the first. The job that holds the keys runs
nothing from the repository. But `promote.yml` comes from `main` like everything else, so a
commit that changes it changes that job, and could change what the page says too: before approving, read
[its history](https://github.com/patch-hq/patch/commits/main/.github/workflows/promote.yml)
on GitHub, and do not approve a change nobody meant.

The tag is
made here because GitHub does not let a workflow tag a commit whose workflow files
differ from main's. If the run fails, start it again; the tag stays.

The files are those of `dev-<version>-mac` when the build's own Mac app landed after it.
A build whose own Mac app has not landed, or landed only after a newer build was released,
is not promoted.

### The stable key

A release is stable because its signed manifest says so. The release key signs every
build of `main`, so on its own it does not say that anyone chose this one. A second key
does: `promote.yml` alone reads it, from the `stable` environment, and a promoted
release carries both signatures. A server on the stable channel and the server's
install script refuse a release that lacks the second. The first release signed with both
is 1.1.4816, and servers pin the key from the first stable release after it.

Do not lose the private half or change the key alone: a server that pins it refuses every
stable release signed with another, and has to be updated by hand with a new install
script. The key was put in use in this order, so that nothing asked for a signature before
releases carried it:

1. Make it, and keep the private half in the password manager:

   ```sh
   node -e 'const c=require("crypto"),{privateKey:k,publicKey:p}=c.generateKeyPairSync("ed25519"),s=b=>Buffer.concat([Buffer.from([0,0,0,b.length]),b]);fs.writeFileSync("stable.pem",k.export({type:"pkcs8",format:"pem"}),{mode:0o600});fs.writeFileSync("release/patch-stable.pub","ssh-ed25519 "+Buffer.concat([s(Buffer.from("ssh-ed25519")),s(p.export({type:"spki",format:"der"}).subarray(-32))]).toString("base64")+" patch-stable\n")'
   gh secret set PATCH_STABLE_SIGNING_KEY -R patch-hq/patch --env stable < stable.pem
   ```

2. Merge a PR that adds `release/patch-stable.pub`. Promotions are signed with both
   keys from then on, and fail without the secret. Promote a build.
3. Merge a PR that sets the same public key as `STABLE_PUBLIC_KEY` in
   `packages/auth/src/release.ts` and `STABLE_KEY` in
   `packages/server/release/install-server.sh`. Installed servers from before this read
   the first signature and still update.

Never store it as a repository secret: any branch's workflow could read it.

### First installs

A new server's command names `packages/server/release/get-server.sh` on the release `install-1`,
published once:

```sh
gh release create install-1 packages/server/release/get-server.sh -R patch-hq/patch \
  --target main --latest=false --title "Server installer" --notes "Starts a new Patch server."
```

It cannot be changed afterwards. If either signer ever is, publish the new script as `install-2`
and change the command where it is given: README.md, the website and the desktop app's setup.

When a stable release closes a security hole, set `OLDEST_RELEASE` in
`packages/server/release/install-server.sh` to its version in the next PR. A first
install has no installed version to compare with, so that is what stops an older
stable release being given to a new server as the latest.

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
`main` branch alone (`stable` holds a second copy of `PATCH_RELEASE_SIGNING_KEY`, alone holds
`PATCH_STABLE_SIGNING_KEY`, and also needs its reviewer's approval): `gh secret set <NAME> --env <environment>`, never without
`--env`, because a workflow on any pushed branch can read a repository secret.
Copies of
every signing key are in the operator's password manager; losing the Android
keystore or the release signing key (`PATCH_RELEASE_SIGNING_KEY`, whose public
half is `release/patch-release.pub`) means every installed copy refuses
updates.

`bash scripts/check-github.sh` fails if one of these settings has changed: a secret held
outside an environment, an environment open to more than `main`, `stable` without its
reviewer, published releases that can be edited, a `main` that takes a commit without its
tests, a release tag that can be moved, or anyone let past those rules. It also fails while
the release new installs download can still be edited, as one published before releases were
made immutable can; promoting a newer build ends that. Every promotion runs it, but a workflow
may not read all of these and only names those it could not, so run it as a maintainer now
and then.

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
protocol 21) keeps the server's own plain secret files beside the sealed one, so the release
before it can be put back by hand on the same data. The order matters: the server
first, then each computer.

What the older release does not know about:

- A restricted job is skipped, not run: its file stays, and it returns,
  restricted, when the server goes forward again.
- A restricted subscription WOULD run with no restriction. Delete them first (below).
- New settings are ignored.
- Webhook secrets. Releases before dev-1.1.4308 look for them in plain, where they
  no longer are: those webhooks refuse every request until each secret is entered
  again.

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

If the previous folder has gone (a second update has happened since), the server
cannot go back: no release that old is signed, so nothing shows that a download
of it is the project's.

A computer that already updated refuses a server older than itself and keeps no
older build of its own. The one build it can go back to is the last stable
release, 1.1.2049, checked against the digest written here. As the user the host
runs as:

```sh
(
set -eu
# linux-x64     70a7d65c562fa83776ea7f528932d7ee112caad2ea973616b16766a51ce139fc
# linux-arm64   900c1fa17198db9ddd22cdedf1483ee6a3c722ef43ec6bbb89dda66fdcd413e2
# darwin-arm64  e95c6e1b8b7c5c6345f3fc65c2ce857dde51316803f01c83bc81bf5f00409fe4
t='<target>' sha='<its digest above>'
cd "$(mktemp -d)"
curl -fsSLO "https://github.com/patch-hq/patch/releases/download/v1.1.2049/patch-host-1.1.2049-$t.tar.gz"
echo "$sha  patch-host-1.1.2049-$t.tar.gz" | sha256sum -c   # on a Mac: shasum -a 256 -c
tar -xzf "patch-host-1.1.2049-$t.tar.gz"
"./patch-host-1.1.2049-$t/install"             # keeps the server address and pairing
)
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

Updates only go forward, and a release is checked before the server switches to it. The check cannot know everything (a port another program has taken, a migration that fails on real data), so a server can be down after an update. It cannot fetch its own fix. Run the installer that the installed release carries:

<!-- recover:start -->

```sh
sh ~/.patch-server/current/install-server.sh --user-mode             # as the user the server runs as
sudo sh /var/lib/patch-server/current/install-server.sh --no-https   # a system service (set up by install.sh)
```

<!-- recover:end -->

It fetches the newest stable release. For a server on the dev channel, add `--release-url https://github.com/patch-hq/patch/releases/download/<tag>/patch-server.tar.gz` with the newest `dev-` tag from the releases page. It stops with nothing installed unless the project's release key signed the release, the release is no older than the installed one and, when no release is named, it is signed as stable. The server keeps its address, settings and HTTPS (`--no-https` only leaves that alone). It ends by printing a pairing code, which you can ignore.

The key it checks with came with the release already installed, so nothing GitHub serves now can replace it. An older release carries no `install-server.sh`: download the script from `main` and run it with the same options.

```sh
curl -fsSLO https://raw.githubusercontent.com/patch-hq/patch/main/packages/server/release/install-server.sh
```

Its key then comes from `main`, which changes only by pull request, and not from the release it checks. Do not recover with a release's own `install.sh`: whoever can edit the release can edit that script, and the key in it.
