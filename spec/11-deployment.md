# Deployment and installation

The server is deployed once by the operator, on an always-on box
(§ Server installation) or on a Mac as a background service (§ Server on a
Mac). A host is installed on each machine, from a signed binary artifact, onto
a machine that has only an OS on it (§ Host installation).

## Host sizing

≈4 dedicated cores, 16 GB RAM with hosted STT.

The voice configuration is Groq for Whisper STT + Kokoro local for TTS. Whisper's CPU load is offloaded to Groq for ~$3–5/month; Kokoro TTS runs on the host using ~1–2 cores during synthesis.

Resource budget on that sizing under typical load:

| Component                 | RAM                      | CPU peak                   | CPU sustained     |
| ------------------------- | ------------------------ | -------------------------- | ----------------- |
| patch-daemon (Node)       | ~500 MB                  | 1–2 cores                  | low               |
| patch-server (Node)       | ~200 MB                  | <1 core                    | low               |
| Agent backend + tools     | ~1 GB per active session | bursty                     | low between turns |
| Kokoro TTS                | ~600 MB                  | 1–2 cores during synthesis | idle              |
| Silero VAD (for barge-in) | <100 MB                  | <1%                        | <1%               |

Whisper STT runs on Groq (no local CPU cost). 4 cores easily handle the rest with headroom for concurrent voice sessions.

### Self-hosting Whisper

Set the speech setting to `local` (Settings, or `patch settings set speech-backend local`) and size the host at ≈8 dedicated cores, 32 GB RAM. `faster-whisper medium.en` runs real-time on 8 cores, ~1 GB RAM, 4–6 cores during transcription. Total time-to-first-audio is ~400ms slower than Groq.

That sizing covers a host running voice. A host on remote STT with no TTS
components installed needs headroom for Node and the agent's own work.

## Topology

One server; one host per host. The server and a host commonly share a
host, and deploy and update independently.

```
   ┌─────────────────────────────────────┐
   │  patch-server (deployed)     :443   │  Caddy → :3970
   │  relay · registry · webhooks        │  the only public component
   └───────▲──────────────────────▲──────┘
           │ outbound WS          │ outbound WS
  ┌────────┴─────────┐   ┌────────┴──────────────┐
  │ HOST: rented box │   │ HOST: laptop (behind  │
  │ (often the same  │   │ NAT — no inbound      │
  │  host as the  │   │ address needed)       │
  │  server)         │   │                       │
  │  patch-daemon    │   │  patch-daemon         │
  │   agent backend  │   │   agent backend       │
  │   Silero VAD     │   │   Silero VAD          │
  │   Kokoro (TTS)   │   │   (Kokoro/Whisper     │
  │   FULL HOST      │   │    optional per host) │
  │   ACCESS         │   │   FULL HOST ACCESS    │
  └────────┬─────────┘   └───────────────────────┘
           │ HTTP streaming
           ▼
     ┌─────────────────┐
     │   Groq cloud    │  Whisper large-v3-turbo
     │   (STT only)    │  ~$0.04/hour, ~50–100ms latency
     └─────────────────┘
```

Hosts dial out to the server, so a host behind NAT and without a fixed address
runs one as well as a rented box does. A server without a public address of its
own is reached by surfaces through a relay (§ Relay).

## Server installation

The server requires one long-lived process, a persistent data directory, TLS
termination, and a publicly reachable URL for webhook and push ingress. It is
built as a release and installed, the same way for every operator. The running server is never a git checkout:
nothing done to source (a build, `git stash -u`, `git clean`) can reach what is
live.

Pads (`14-design-web.md` § Pads) draw pictures of changes and card thumbnails in a headless Chromium on the server host, so the host needs one installed for the server's user (`npx playwright install chromium`), and able to run Chromium's sandbox (`02-host.md` § Browser). The server's installer sees to both, on install and on every update; what it cannot do, it warns about with the commands to run. A Send or a thumbnail on a host without either fails with that reason; nothing else depends on it.

`pnpm build:server` builds one directory and a
tarball of it:

```
patch-server-<release>/
  patch-server        launcher — what the systemd unit runs
  install             installer
  server.env.example  config template
  server/             the server's dist + production node_modules (pure JS)
  web/                the SPA it serves at /app
  build-info.json     release, version, gitSha, builtAt, serverSha, web
```

The server and the SPA it serves are one release, so they cannot drift apart.
It is pure JavaScript and runs on any OS/arch with Node 22.14 or newer.

`<release>/install [--home DIR]` lays out the install home (default
`~/.patch-server`):

```
~/.patch-server/
  versions/<release>/   this release and the one it replaced (the old server runs from it until the restart)
  current               -> versions/<release>, swapped atomically
  data/                 the server's state (registry, jobs, attachments, …)
  keys/                 Linux only: the secrets keys, one systemd credential per account
  downloads/            the update channel: host artifacts, APK, desktop feed
  server.env            config + secrets, mode 600 — the unit's EnvironmentFile
  logs/server.log
  logs/update.log       what an install the server started for itself said
```

The server needs a place to keep its secrets key outside `data/`: on Linux that is `systemd-creds --user`, which needs **systemd 256 or newer**; on a Mac it is the login Keychain. On an older Linux the server starts but states that it cannot keep Patch's keys safe, and no account or key can be saved.

A first install writes `server.env` from the template and carries straight on:
nothing in it is required (`01-server.md` § Starting with no settings).
`--public-url` records where devices reach the server, which the pairing code
and the host-install command carry. An install copies the release into
`versions/`, swaps `current`, writes and restarts the `patch-server` systemd
unit (a launchd agent on macOS, § Server on a Mac), and reports whether
`/api/healthz` answers with the release's commit. Every doubt about a release is
settled before the swap: the installer runs the copy's `patch-server check`
first, as the user the server runs as, and a release that cannot run here
(code or native modules that do not load, a config the server would refuse, a
database whose schema this build can neither open nor upgrade, locked secrets
whose key the key store cannot give) stops the install
with one reason and nothing changed — `current`, the running server and the
hosts stay as they were. The check only reads: it opens each database without
touching its `-wal` or `-shm`, reads a version from the header whatever the
database's size, and asks nothing of a move in progress (a server prepared as a
move's target, or one that handed over, still installs). It cannot prove a
migration succeeds on real data or that the app renders; CI proves both on a
server updated from the previous release: the migrations on data that release
wrote, and that the signed-in app opens (`scripts/open-check.mjs`). After the swap the install only
goes forward: a server that takes long to answer (a migration of a large
database) is reported, and `current` stays on the new release, and a server that dies at start cannot fetch its own fix: the recovery is the install script that release carries, run by hand (`deploy.md` § A server that dies at start). `--system` writes a system unit
running as `--user` instead of a user unit; `--no-service` stops after the
layout, for machines without a service manager. The launcher points the server at `data/`,
`downloads/` and the release's own `web/` itself; `server.env` cannot move them.

`<home>/current/patch-server pair` asks the running server for a pairing code
and prints it as a QR and as text. The first run on a fresh server also makes
the account. It keeps no credential: each run is given a local one
(`10-auth.md` § Local credentials) to open the pairing window with, listed in
Linked devices as `server-admin`.

### One command

On a fresh Linux box with systemd, `install.sh` — published beside the release
tarball, its checksum and a copy of the tarball under a name that never
changes — installs a server with HTTPS:

```
curl -fsSL https://<server>/api/server-release/install.sh | sudo sh [-s -- --domain NAME] [--email ADDR]
```

It makes a `patch` user, installs the release into `/var/lib/patch-server` as a
system service, provisions Node 22 into that home when the box has no Node 22.14+,
and runs Caddy (`patch-caddy.service`, its own binary, nothing shared with a
Caddy the box already has) as the TLS front: a Let's Encrypt certificate for
`--domain`, or with none for `<ip>.sslip.io`, a name that resolves to the box's
own address so there is nothing to register. The installer says that name depends on
sslip.io, whose operator decides where it leads. Ports 80 and 443 must be free and
reachable. It then waits for the certificate, makes the account and prints the
first pairing code, and leaves `patch-server` on the path for the next
(`patch-server pair`). Running it again upgrades. On such a system install root owns the home, `versions/`, `current`, `node/` and `server.env` (readable by the `patch` group), and the `patch` user owns only `data/`, `downloads/`, `logs/`, `keys/` and its cache and configuration folders, so nothing root runs on an upgrade is a file the service could have written. Root takes the home before it looks at anything in it, takes the older releases too, replaces `server.env` with its own copy, and stops unless its `PORT`, `HOST` and `PATCH_SOCKET` are exactly a port, an address and a socket in a `/run/patch…` folder. The unit opens `logs/server.log` after it has become the `patch` user. A Node the service user could have written is replaced without being run. An existing install is converted by its next upgrade as root, and a server already running carries on if that upgrade fails.

Known limit: the desktop app's Another device (`05-surfaces.md` § Desktop first run) asks for the code `install.sh` prints, which it can only produce for a server with a public address or a relay.

Every download is checked against the signed release manifest (§ Release
verification) before anything installs, and a failure at any step stops it
with the reason. `--no-https`
serves plain HTTP on `:3970` for a LAN or an existing proxy; `--user-mode`
installs for the current user with no root and no HTTPS, to try it out.

Put a TLS reverse proxy in front of `PORT` (Caddy, nginx), sending `/device/*`
to the host's port and everything else — `/audio/*` included — to the server, which relays each voice session to the host that owns the chat (`07-voice-app.md` § Reaching a non-Manager host's audio WSS).

Instead of a port, the server can listen on a Unix socket (`PATCH_SOCKET`, an
absolute path; the port stays the default). Nothing that clears ports can find
or kill a socket. It cannot be combined with a relay, which tunnels to a TCP
port. The installer offers it with `--socket [PATH]` (default
`/run/patch/server.sock`, HTTPS installs only; on such an install the folder is `/run/patch` or `/run/patch-<something>`): systemd creates the directory,
Caddy joins the server's group and proxies with `reverse_proxy unix//run/...`,
and `patch-server pair` follows `PATCH_SOCKET`.

## Server on a Mac

On a Mac the server is its own launchd service, run by the Node the app carries (§ Desktop app hardening), like the host (`02-host.md`
§ Desktop app and the local host). Choosing "This computer" in the desktop
app's first run (`05-surfaces.md` § Desktop first run) installs the server
release the app carries into an install home laid out as in § Server
installation, registers it as a launchd agent for the user, and starts it.
The desktop app is the server's client, not its host: it carries its own screens
(§ Desktop web bundle) and takes only data from the server. Quitting the app leaves the server
running, and opening the app again connects to the running server. The server
runs while the Mac is awake; it stops when the Mac sleeps and when it shuts
down, and starts again at login and on wake. There is no in-app stop. A newer desktop app installs the server release it carries and
restarts the service onto it.

The agent is `io.github.patch-hq.server`, registered from
`~/Library/LaunchAgents`, running the install home's `current/patch-server`
with the app's own Node on a loopback port chosen once and kept. The home is the
app's `server` folder (`data/`, `downloads/`, `logs/`, `versions/`, `current`).
Any program on the computer can listen on that port while the server is down, so
the app never uses it: the app holds a loopback port of its own for as long as it runs, and
joins each connection to the socket in the server's data folder (`10-auth.md` § Local
credentials). The host on this computer uses the server's port, which is also the address the app shows.
Opening the app enables the label, which an older app's turn-off may have
disabled, and starts the agent. A desktop install from before the agent, whose app
started the server as its own child process, is migrated on its next launch:
the child is stopped once, the same folder becomes the agent's home, and nothing
in `data/` moves.

## Moving the server

The server's data folder is self-contained (`01-server.md` § Data folder), so moving the server is carrying that folder to another machine. A person does it from the app: pick a host, and that host installs the server, stops the old one, copies the folder, starts it and brings every other host across. The new server is the same server: same accounts, chats, credentials and relay channel, so devices that reach it through the relay follow it without being touched.

What can move: a server reached through a relay (`10-auth.md` § Relay) and run by a service manager (the systemd unit, or the launchd agent a Mac gets), whose release is published on its own downloads (`server-release/`), to an online host. Anything else is refused with a reason before anything stops: `not_relayed`, `relay_down`, `not_managed`, `no_release`, `host_offline`. A server reached only by its address is refused because hosts and devices have nowhere to follow it to.

The target host runs the move; the old server only answers it. The secrets key is not in the data folder, so it is carried on purpose: while the old server is frozen the host asks for the keys over the same authenticated link (`GET /api/server-move/keys`), the installed release's `patch-server key import` checks each against that account's copied `secrets.json` and stores it (Keychain, or a credential under the new home's `keys/`), and only then is the commit called. The old server notes in `server-move.json` that they were taken, and refuses to commit for a host that never took them (`keys_not_taken`). A key that does not decrypt the copy fails the move, the copy is discarded and the old server comes back as it was. A move that ends after the keys were given says so in its reason, since the target then has everything the server holds.

The host's credential alone opens none of this: each call that stops the server, takes its data or gives the move up is signed with the key the host was added with, as an app's calls are (`10-auth.md` § Proof of the device key), and is refused `403 needs_host_proof` without it. A host whose Patch is too old to sign, or that was added before hosts had a key, is updated or added again first. A target that has not asked for the data within an hour of being asked gets none of it, and the move is `failed`.

1. Install the server. The host downloads the release the old server publishes and installs it into `~/.patch-server` (`--no-start`: the files and the service are laid down, nothing is enabled or started). Cancel is free until the copy is committed.
2. Stop the server. The old server tells every capable host where the relay is (`server.endpoint`), writes `server-move.json` (`role: source`, `state: frozen`) durably, and exits with status 75 so its service manager restarts it. It comes back _frozen_: listening, holding its relay channel, serving only the move routes and `/api/healthz`, with no registry, chat or host work. Frozen is a state of the data folder, so a crash and restart anywhere in the move comes back the same way. It hashes the folder into a manifest (sha256 per file and the effective config that lives outside it, such as `PATCH_RELAY_URL`) and its root hash, and the host polls `POST /freeze` until it answers.
3. Copy the data folder. The host pulls the manifest in pages and the files in ranged chunks (48 KiB, under the relay's 128 KB message cap) over the link it already has, six files at a time, into `data.partial`. Each file is hashed while it is written; a mismatch is fetched again, then fails the move. A path that would leave `data.partial`, a mode beyond ordinary permissions, or any setting but `PATCH_RELAY_URL` fails the move, and `data.partial` is the user's alone (0700). A file part-way is resumed from the last whole chunk, so a dropped link or a restarted host loses a chunk, not the copy. The host reports progress; the old server relays it to surfaces. Anything that fails before the commit unfreezes the old server (exit 75 again) and the host discards the copy; the person sees `failed` with the reason, and Cancel does the same.
4. Commit and start. The host re-hashes `data.partial` against the root hash, writes a receipt (`move-receipt.json`) beside the data folder (outside it) and an `incoming` marker inside the copy, then calls `POST /commit`. The old server writes `handed-over` durably; from here the move only goes forward. The host calls `POST /release` once (its answer may die with the server), the old server drops its relay channel and exits 0, which neither service manager restarts, and the host renames `data.partial` to `data`, applies the carried config to `server.env`, and starts the service. A new server whose data folder holds an `incoming` marker starts only if the receipt beside it matches the move id and root hash (it then writes `target`/`arrived`); otherwise it exits 78, which is not restarted. A server whose marker says `handed-over` exits 0 at once.
5. Reconnect hosts. The new server counts each host's connect event against the hosts the move expected, and `server.move.progress` reaches `done` when all have connected. Hosts already told `server.endpoint` dial the relay through a loopback bridge, so they find the server where it has gone.

The old data folder is never deleted, so the old machine still has the data and keys; the Move screen says so when the move is done, for the person to delete it. `patch-server move --reclaim` on the old machine, once nothing is answering on the relay, turns its `handed-over` marker back into a running server (for a move whose target never came up). It asks for that machine's administrator, as recovery does (`10-auth.md` § Local credentials). A source killed after it wrote `handed-over` and before the target got the answer is ambiguous: the target's commit call fails, it discards, and the person reclaims.

On a Mac the desktop app watches its server's data folder; when the marker says `handed-over` it turns the launchd agent off, saves the connection as a relay connection with the same credential, and relaunches. The agent is `KeepAlive: SuccessfulExit=false` with `PATCH_SERVICE_MANAGER=launchd`; the systemd unit is `Restart=on-failure` with `RestartPreventExitStatus=78` and `PATCH_SERVICE_MANAGER=systemd`.

Older hosts report no `serverMove` and are refused as targets; they are not told `server.endpoint`, so a host that is too old to follow stays on the old address and is counted as not reconnected. Above 2 GiB the start request must carry `confirmLargeCopy: true`, so the app shows the size first.

## Relay

`patch-relay` is the relay of `10-auth.md` § Relay: one small Node process with
no state, set up by `PORT` (default 8787) and `PATCH_TRUSTED_PROXY`, the header its proxy writes the caller's address in, believed only from a proxy on the same machine. It is run behind a
TLS reverse proxy that passes WebSocket upgrades (`reverse_proxy 127.0.0.1:8787`
in Caddy), and the address people use is its `wss://` address. A server uses a
relay when `PATCH_RELAY_URL` names one; a server the desktop app installs on a
Mac uses the project's hosted relay unless that is set. Anyone may run their own and point
their servers at it. A server with a public address and no relay still uses the relay's slot directory for typed pairing codes (`10-auth.md` § Surface linking), at `PATCH_RELAY_URL` or the hosted relay; it does not hold a channel there.

The project's hosted relay is `wss://relay.patchhq.dev`: the same protocol as a
Cloudflare Worker with one Durable Object per channel.
Its sockets hibernate, so a connected but quiet channel costs nothing, and it
runs on Cloudflare's free plan. The release workflow deploys it from `main` when
the relay's code changes: one job builds it, and the job holding the Cloudflare token uploads that build and installs nothing. One set of behaviour tests
runs against the Node relay, against the Worker under `wrangler dev`, and against
the live address.

## Host installation

The host is built as a per-OS/arch binary artifact and installed; the runtime
model and first-run contract are in `02-host.md` § Runtime and installation.

The artifact holds one bundled JS file (the host and its pure-JS dependencies),
a pinned Node runtime, the platform's native addons — currently
`onnxruntime-node` for Silero VAD — and `silero_vad.onnx` itself, the one model
weight inside the artifact, at ~2 MB. Targets are macOS arm64 and Linux
x64/arm64. macOS x64 is not a target: `onnxruntime-node` ships no darwin-x64
binary, and every artifact carries VAD rather than making it an optional
download, so the target cannot be built. Requirements on the result:

- It installs and runs on a host carrying only an OS.
- It is named, with its sha256, in the signed release manifest, which is what the self-update path verifies against (§ Release verification). On macOS its binaries are also code-signed with the project's Developer ID.
- It reports its version, which drives the stale-host indicator in Settings →
  Hosts and the host's self-update against the server's manifest.

A host sends its key to whatever answers at its server's address and then does
what it is told, so the address is `https://` (or `wss://`), or plain `http://`
on the host's own machine (`127.0.0.0/8`, `::1`, `localhost`, which is also what
a relayed host dials). Any other plain address is refused: the install script
and the installer print why and exit 78 without contacting it, and a host that
already has one stays up but does not connect, saying so in its log and in
`patch host status` (`serverRefused`). The rule covers every address the host
dials for its server, including a relay named by `server.endpoint`. To allow a
plain address on a network you trust, set `PATCH_ALLOW_PLAIN_HTTP_SERVER=1` in
the host's own environment by running the installer with it set
(`PATCH_ALLOW_PLAIN_HTTP_SERVER=1 ./install`), which writes it into the service
unit. Nothing the server sends can set it.

The command that adds a machine fetches an install script and runs it with the code in
`PATCH_JOIN_CODE` (`10-auth.md` § Host registration). The server is its only source. With a
public address it is `curl -fsSL <install.sh> | PATCH_JOIN_CODE='<code>' sh`, where `<install.sh>` is the server's own `/api/daemon/install.sh` and
the build comes from the server. Without one (a server run by the desktop app is
on loopback with a relay channel), the machine cannot reach the server to ask,
so the command fetches the release's own `install-host.sh` from the project's
releases (published in every release beside the server installer) and runs it only
if it has the sha256 the server's signed `release.json` gives it, the code
carries the relay and the release, and the script downloads that release's host
build and verifies it against its manifest before the installer registers the
machine through the relay and leaves the host dialling its server through it
(`02-host.md` § Installation). The script hands the installer the size of the
download, and the installer reports its stages (connected, download, start) to
the server for the surface to show. The installer pairs before it registers the service, so nothing is left registered when pairing fails; a fresh host given no pairing code exits 64 up front. The download itself runs in the script, before any Node code exists, so it cannot report live: the size appears once it has finished.

The agent backend, the large voice weights (Kokoro TTS, local Whisper) and Python
stay outside the artifact and are provisioned on the host (`02-host.md`). Voice
is optional at install, but the first meeting on a host with no speech set up
prompts the user to add a speech API key or download these models
(`02-host.md` § Speech set-up).
Carrying them would put CPU-torch, a spaCy model and a multi-GB weights set into
every install on every host, ahead of any use of voice. Those two components
install into a host-local components directory, with a Python environment the
host provisions at that point (`18-tech-stack.md`). Silero VAD's weights are
the exception the size test allows in: ~2 MB, needed by every host, so they ride
in the artifact (`02-host.md` § Installation).

Updating never waits unboundedly. Each network step of a host self-update (the
manifest check, the artifact download) is limited to 2 minutes, extraction to 2
minutes and the installer to 5 minutes; a step that overruns ends the attempt
with a message naming what timed out, and the update can be requested again.
The desktop
shell's update check is likewise limited to 2 minutes and runs one at a time;
overrunning is recorded as a failed check, never as up to date. An attempt that
could stall forever blocks every later request, because requests join the
attempt in flight.

A host keeps the version it runs and, until the new host is ready, the version it
would put back (`02-host.md` § Judging a new host); older version folders are
removed once the new host has said it is ready.

## Env

`~/.patch-server/server.env` on the server host (written by the installer, never
committed). Everything in it is optional (`01-server.md` § Starting with no
settings):

```
# Where devices reach this server, for the addresses it hands out.
PATCH_PUBLIC_URL=https://patch.<your-domain>
# User timezone. The default zone the CLI puts on a cron trigger it creates; a job
# carries its own zone thereafter (see 08-triggers-and-jobs.md).
TZ=Europe/London

# Push (Android) — nothing to set here. The server posts to Expo's push API,
# which takes no server-side credential; the FCM V1 credentials that actually
# reach the device are a one-time upload to the EAS project (see § Mobile updates).

# Voice
# The speech engine is the in-app speech-to-text setting, not an env var.
# Provider keys (Groq, Gemini, OpenAI, Anthropic, ...) are not set here: they are
# the account's, added in Settings → Connected services, stored on the server
# and sent to every host (02-host.md § Provider keys).
# Voice model files are downloaded by the host on demand into its own
# host-local components directory, which the host resolves itself
# (02-host.md § Optional components).

# Agent backend credential (host)
# Optional. This host's own login, like `claude login`. The shared accounts on
# the server are what turns use. See 10-auth.md.
CLAUDE_CODE_OAUTH_TOKEN=...
```

`CLAUDE_CODE_OAUTH_TOKEN` is the host's, not the server's: it is set when running
the host installer, which puts it in the host's own store if that has never been
written. It is never in the service definition, the host's environment or its
stored settings, and an update clears it from all three on a host installed
before. A container has no installer, so there the host takes it from its
environment at first start. Provider
keys are never set in an environment: Settings → Connected services stores them
on the server and sends them to every host. The rest are the server's.

## Deploy guide

Canonical source is `main`. Deploying the server means building a release and
installing it (§ Server installation):

```sh
pnpm build:server                                   # → dist/server/patch-server-<release>/
dist/server/patch-server-<release>/install          # installs into ~/.patch-server
```

A server following a release channel does exactly that for itself, with each
release it mirrors.

The desktop app, the Android app and the host are builds, not
deployments — artifacts a person installs:

```sh
pnpm build:desktop   # Mac app → /Applications (signed release needs Apple creds); carries the server release and this Mac's host build
pnpm build:android   # APKs (Patch and Patch Voice) — no server address is built in
pnpm build:host    # host artifacts per OS/arch → published for install + self-update
```

The host artifacts are published to the server, which serves them with a
version manifest: that one channel feeds both a new host's install command and
every existing host's self-update (`02-host.md`).

Nothing host-specific is committed. Getting a build to a particular place — a
remote box, a phone — is host-specific and lives in a git-ignored
`scripts/local/`.

The rules that must hold, wherever it runs:

- a server deploy completes without touching any host. Hosts dial out and
  reconnect with backoff (`12-error-and-offline.md`), so a server restart drops
  every host's link and each host restores itself. Chats in flight keep
  running, hosts resend what the server had not acknowledged
  (`01-server.md` § Host outbox), and nothing is marked failed because
  the link dropped.
- server and host versions are independent. The wire protocol is the
  compatibility contract: the server states the host version range it supports,
  and a host outside that range is shown as needing an update. Inside the range
  either side may be newer, and every reader tolerates a newer sender
  (`03-wire-protocol.md` § Forward compatibility); the committed contract
  (§ Compatibility contract there) is what stops a change from breaking a
  supported older peer.
- web is part of the server release, so a server deploy always carries the
  current UI. A UI-only deploy assembles a release around the RUNNING release's
  server, so it never ships a new server
  version, and restarts the server onto it.
- SPA cache headers make new deploys land immediately. The server serves
  `/app/index.html` (and the SPA-fallback routes) with `Cache-Control: no-store`
  — the HTML is NEVER cached, so any load/reload fetches the current document,
  which references the current content-hashed bundles. The hashed build assets
  (`/app/assets/*`) are served `Cache-Control: public, max-age=31536000,
immutable` — safe to cache forever because a rebuild changes their filename.
  Because the names are content hashes they never collide between releases, so
  the server answers an `/app/assets/*` request from the current release first
  and then from any other release the install still keeps (`versions/*/web`);
  a page opened before a deploy never meets a chunk that has gone missing. An
  asset no kept release holds is a plain 404.
  This is what lets a surface pick up a deploy on an ordinary reload, with no
  force-reload. See `14-design-web.md` § Live updates for the in-app watcher
  that makes the reload automatic.
- mobile: native vs JS. A native change (new module, permission, icon,
  `app.config` plugin, `version` bump) needs a fresh APK; a JS-only change
  ships over the air (§ Mobile updates) with no reinstall.
- verify, don't trust exit 0. Poll `GET /api/healthz` until `gitSha` matches
  HEAD (fail loudly on timeout); assert the published APK URL returns 200. NO
  FALLBACK — any failed step aborts.

### Updates in lockstep

Server and hosts must run one version, because the wire protocol can change
between versions. A release therefore costs each host one drop, not two:

- When the server sees a mirrored release newer than itself, it sends every
  connected host (and each host that connects while the release is waiting)
  `host.stage {version}`. The host downloads and verifies that build and keeps
  it staged, without installing. A host with auto-update off ignores it.
- When the server restarts into that release, its going-away notice carries the
  target version (`server restarting into <version>`). A host with exactly that
  version staged installs it at once, from the staged copy, without contacting
  the server (which is down). The server and the host come back together. The
  notice can only select a build this host has already staged. What is staged is
  the tarball and the signed `release.json`, checked again as it is installed; one
  that no longer verifies is dropped, and the host downloads the build on its next try.
- A host without it staged (offline, failed download) updates on reconnect: when the server's verdict is `too_old` (`03-wire-protocol.md` § Version verdict) and the host build the channel publishes is the server's own version, the server sends `host.update`. A host inside the supported range updates itself when idle, but never past the server: an unattended update installs only a build no newer than the version in the server's greeting (and waits while that is unknown), so a newer published build is taken through the staged path when the server restarts into it, or by the next check once the server runs it. A manual Update goes straight through. A host ahead of the server, or too old with no matching build published, is not sent anything and the server logs it at info. With auto-update on no surface shows a version gap; see `03-wire-protocol.md` § Version verdict.
- An update a chat was allowed is still allowed after the host restarts, with
  automatic updates off too. The request is kept in a file agents are kept out of, and it serves
  once: it is marked as begun with the update. The update record beside it, a plain file, says how
  the update went; a request written there installs nothing and is told to no chat.
- The swap does not wait for running turns: every turn and other piece of
  host work survives a host restart (`02-host.md` § Host restarts).
- A release never cuts a voice call. The server does not install its own update
  while any call's line is up (connecting, live or being brought back) by the
  hosts' records — a direct call included, whose audio never passes through it —
  and a host does not install one while it holds such a call (`02-host.md` §
  Self-update holds for calls). A paused call has no line to cut and holds
  nothing: its record survives either restart. Each installs when its last line
  goes down. Neither waits for a limit and neither installs anyway: a
  server whose update has been deferred for 30 minutes logs an error, and again
  every 30 minutes, and a host shows "Update waits for the call to end" in its
  update status. Servers and hosts then briefly run apart, which the protocol
  range already allows. A restart that is not a release (a crash, a manual
  restart) is ridden out by the call coming back as a new session
  (`07-voice-app.md` § A dropped call comes back).
- A failed stage is logged as an error and the host falls to the reconnect
  update; it is never hidden.
- Staged builds live in `<patchHome>/staged/<version>`; those at or below the
  running version are removed on start.

### One update switch

One account-wide switch, Update automatically, decides whether any part of
Patch moves to a new release: the server, every host and the desktop app.
Updating one part on its own while the switch is off is a bug.

- On: releases are mirrored and installed as they appear, the server first and
  the hosts behind it (§ Updates in lockstep). The user sees nothing except one prompt in the window.
- Off: the release mirror only notes which release is on offer
  (`release-available.json`); it downloads nothing, so nothing a host or the
  desktop app reads from the server moves, and the server does not install
  itself. Settings → Updates shows the version, the one available, and one
  button, Update everything (`POST /api/update-all`). That lifts the hold for
  one release: the server mirrors and installs it, then tells every host to
  update. The hold returns once the server is on it and every online host is on it
  or has reported why it could not be, or after two hours if that never happens.
- `GET /api/version` reports `release: { available, autoUpdate, updating, failed? }`.
  `failed: { version, reason, at }` is a release the server tried to install and
  refused before switching to it. The server does not try it
  again on its own: the failure is held in memory until a newer release is
  mirrored, the server restarts, or Update everything is pressed. Updates shows
  Update failed with the reason in the Status row and offers Update everything
  whatever the switch says. It shows the same for a host whose update failed or
  was put back, with the reason in that host's row.
- The window has one prompt, never two: "A new version of Patch is ready." with
  one Restart button. In the desktop app the shell owns the question: it folds
  its build staged by Squirrel and a newer web bundle that has fully arrived
  (§ Desktop web bundle) into one state the banner displays. Nothing is shown
  while either is still downloading. Pressing it relaunches the app into its
  staged build, or runs the new web bundle. With the switch on, a staged web
  bundle runs by itself once no window is in front and no call is live, so the
  prompt only appears for what cannot apply unseen.
  Each version is handed to Squirrel once, and a copy of the app opened while
  Squirrel's installer is running hands over to a helper and quits. Hosts and the server never
  prompt. A restart that fails says so and says what to do.

## Release verification

A release is a flat folder of files with two more beside them. `release.json`
names every file in the release by size and sha256, with the release's
version and commit, the host build for each target, and the one URL and
digest of each third-party download an installer makes
(`release/third-party.json`). `release.json.sig` is the project release key's
signature over those exact bytes, in OpenSSH's signature format with the
namespace `patch-release`.

The public key is `release/patch-release.pub`. It is built into every updater
(`RELEASE_PUBLIC_KEY`, `packages/auth/src/release.ts`) and written into the
install scripts. Nothing an installed copy downloads can supply or replace it.

A first install has no key yet: it takes the key with the script. A new host
trusts the server that gave out its command: the script comes from that server, or
from GitHub and runs only if its sha256 is the one that server's signed release
names. A new server starts with `get-server.sh`, published once on a GitHub release of its
own (`install-1`) that cannot be edited. It carries both public halves, and runs the latest
release's `install.sh` only if both signed that release as stable and it names that file. So
a first install trusts GitHub to keep that one file as it was, and nobody who can only publish.
Every update after a first install trusts only the key. The
fixed-name downloads on the website are not in the manifest: the Mac app is
covered by its Developer ID signature, and a first APK or Linux AppImage by
GitHub alone.

An installed server release carries the same script (`current/install-server.sh`).
It is the one way to fetch and install a server release by hand, and its key was
on the machine before the download.

Everything that installs a release, the phone installing a new APK included,
makes the same check (`verifyRelease`; the install scripts with
`ssh-keygen -Y verify`):

- the signature over `release.json` verifies against the built-in key;
- the signed version is newer than the one running, which is what stops an
  older, validly signed release being served again. For the desktop app that is the version
  of the app the release carries, which is often older than the release: it comes from
  `desktop-latest.json` or `desktop-linux-latest.json`, held to the manifest, never from the
  update feed, which is not signed (the server's install script
  also takes the same version, as a repair, and takes GitHub's latest release only
  if it is signed as stable). A first install has no running version: a host joining
  through a relay takes only the version its join code names, and the server's script
  takes GitHub's latest release only from `OLDEST_RELEASE` on. A host taking a server
  over installs no server release older than itself;
- each file it installs hashes to what the signed manifest says.

The Android TV app does not make it: its install session is pinned to its own
package, and Android refuses an APK with another signature or a lower version
code.

Only a server knows a channel. A host, the desktop app and the phone take any newer
signed build their server offers, because they must run the build their server does
and an operator may move it between channels. A host's unattended update never goes
past its server's own version.

A failure at any of these refuses the update and says why where that updater
reports its status. There is no other check to fall back to.

The desktop app's This computer does not download a host: it runs the installer
in the host build the app carries, which the app's own code signature covers.
No script from the server is run.

Downloads of other people's software that happen after installing are fixed the
same way, in `packages/auth/src/pins.json`: one versioned URL, size and sha256
each, shipped inside the signed build that downloads them and checked by the
same verify step. That covers uv, the speech models on a host and in the desktop
app, spaCy's English model, Codex and Claude Code. The list is never read from the place a
download comes from, and a new version of any of them is a change to the list.
Python packages come from each sidecar's `uv.lock`, with the tools that compile
a source-only one from its `build-requirements.txt`, both by hash. The vendored
Node, Silero and Smart Turn files are pinned in `scripts/fetch-vendor.mjs`.

Claude Code is pinned for its first install only. Where a computer has none, the
host installs the build in the list, and from then on Claude Code's own updater
(`claude update`) keeps it current, as it does in the user's terminal.

A build is signed in one place, the `sign` job of `release.yml`, the only job
given the artifact, phone-update and Android keys. It
installs no dependencies and runs one script, `scripts/sign-release.mjs`,
which imports only Node's own modules, so nothing a build job installed runs
beside a key. The script refuses a key that is not the committed public key's
other half. The job then checks the result with the runner's own `ssh-keygen`
and `sha256sum` — the signature against the committed public key, every file
against the manifest — and publishes that folder with nothing added.

The large files are uploaded while the tests run, by a job that holds no key and
installs nothing, to a draft release (`scripts/publish-release.sh`). Only people who
can write to the repository see a draft, and no updater takes one. The `sign` job
trusts nothing in it: it compares the size and sha256 GitHub gives for each file with
the folder it signed, uploads what is missing or differs, removes what does not belong,
and only then makes the release visible. The draft of a release that fails is removed
by the next.

A release also carries what updaters from before `release.json` read:
`signingPublicKey` and a `sig` per tarball in `host-latest-<target>.json`, a
`.sig` beside each host tarball (made with `PATCH_ARTIFACT_SIGNING_KEY`, in the
same job) and `patch-server.tar.gz.sha256`. They let those installs take a
release; no current updater reads them.

Only main signs. Each job that reads a secret names a GitHub environment that main
alone may use (deploy.md § Secrets); a run on another branch builds and tests.

A stable release is the dev release's files published again by `promote.yml`,
with one line added to `release.json`, `"channel": "stable"`, and the manifest
signed again. A development build has no such line. A server on the stable channel
refuses a release that is not signed as stable, whatever GitHub's prerelease flag
says; the flag only says where to look. Signing one needs the approval of the
`stable` environment's reviewer. The job that holds the keys signs with the runner's own
OpenSSH and runs nothing from the repository; jobs without a key check the build before it,
and the result after it. `release.json.sig` of a stable release holds two signatures over
the same bytes, the release key's and then the stable key's (`release/patch-stable.pub`).
The server and its install script pin the stable key (`STABLE_PUBLIC_KEY`,
`isStableRelease`) and take only a release with both for a stable one. A build from before
the pin reads the first and ignores the second (deploy.md § The stable key).
Only a server on the stable channel, the server's install script and a desktop app with no
server to follow (§ Version reporting, "Desktop update feed") ask whether a release
is stable: everything else follows its server. The fixed-name copies a stable release adds for
the website are not in the manifest, and servers do not mirror them.

The APKs are built under a key made for the run and thrown away; `sign-android` in
mac-app.yml, which installs nothing,
puts the Android release key's signature on them and refuses one whose
certificate is not `release/android-certificate.sha256`, the certificate installed
apps have.

The Mac host and app are built unsigned, too. Two jobs hold the Developer ID
certificate: `mac-sign` in release.yml signs the host, and `sign` in mac-app.yml
puts that host in the app, signs it and, alone holding the Apple notarisation
key, notarises the disk image with the app in it (one submission, stapled to
both) and writes `latest-mac.yml`. Both install nothing and run
`scripts/mac-sign.mjs`. Entitlements and identifiers come from the
checkout, and the signed code must satisfy the
requirements in `release/mac-requirements.json`, which installed copies check
before they accept an update or keep a macOS permission. A job with
no secrets runs each result before it is published. This keeps a build
dependency from reading the keys, not from putting code into what is signed.
Both sign while the update proof is still running; neither result is published
unless it passes.

A desktop app the release has no new build of is carried from the last release. The
`sign` job alone carries one (`scripts/carry-apps.sh`): that release's signature must
verify against the committed key, and every carried file must be one it was signed over.
So a carried app is the bytes an earlier run built and checked, whatever has been done to
the published files since.

The apps, for the Mac, Linux, Android phones and Android TV, follow their release. `release.yml` publishes
without waiting for them: the release carries the last ones published, and starts `mac-app.yml`
to build the new ones, always all from one commit. Once the Mac's is
signed, notarised and run, the Linux one has started, the Android ones are signed, and the commit's own release is out, that workflow's
`publish` job takes a copy of the newest dev release, checks its signature and every file,
swaps the apps' files, signs `release.json` again with the same release key and
publishes the whole as a release of its own, tagged `dev-<the app's version>-mac`. The
version, the commit and every other file stay as they were. The two publishing jobs share
a lock. So that the apps have it for well under a minute, their large files are uploaded while
they are being checked, to a draft that is trusted no more than a release's own is. Apps
older than those the release has are refused. If one fails, none is
published, and the newest release keeps the last ones. An installed phone app looks for its new build under
the release's own version, so `scripts/name-phone-apps.sh` names an APK after the release it is
put or carried into; `android-latest.json` says which build it is. A server that already
serves that version fetches only the files that changed.

A published release is never changed. Each is filled as a draft and published once,
complete, by `scripts/publish-release.sh` (`promote.yml` publishes a stable one the same
way, through `gh release create`). So of the dev releases of one version, the last
published holds the newest of everything (`scripts/newest-release.sh`): it is what the
next release carries its apps from, what the next apps are put into, and what the update
proof updates from. A release that holds no build, such as `install-1`, is never taken for one.

Three jobs publish builds, and no other: `sign` in `release.yml`, `publish` in `mac-app.yml`
and the one in `promote.yml`. Each checks the signature and every file first. The first two
publish the dev channel, which does not wait for the full tests: a dev release is a commit whose pull
request passed the tests it affects, that built, and that the release before it updated to.
The third publishes the stable channel, and refuses a commit the full tests have not
passed on (`scripts/check-tested.sh`).

The runners that test a commit hold no key, but what they run decides whether it is released.
Their system packages (Chromium's libraries and fonts, Xvfb, the keyring) are kept in GitHub's
cache, which only a run on main can write for other branches to read. Nothing in the cache is
believed. Ubuntu's signed index is kept with the packages, and before any is installed
`.github/actions/ci-setup/kept-debs.sh` checks the index with the Ubuntu key on the runner
image, each package list against the index and each package against the lists. If one does not
match, the job fails and nothing is installed. Without a kept set, they are downloaded through apt.

## Desktop web bundle

The desktop app carries its own screens, like the phone app. The window never
loads screen code from the server: it loads the web UI the app holds on disk and
asks the server only for data. A screen not opened yet therefore never depends on
the server still holding the version the window started on, and with the server
unreachable the app still opens.

- Two copies. The web build inside the server release the app carries
  (`resources/server/web`) is the floor. Newer versions are downloaded under the
  app's data folder (`web-bundle/versions/<version>`). The app runs the newest of
  the carried build and the downloaded one it last applied, so installing a newer
  app is never undone by an older download.
- Loaded from the app. The window loads `patch://app/app/`, a scheme the app
  itself serves from disk. Nothing listens on a port, so the page's origin is one
  fixed string that no build, port or network can change, and the browser storage
  held for an origin (layout, drafts) stays with the app for good.
  `/app/*` is read from the running bundle (content-hashed `assets/*` from any
  version held, so a window on an older version never meets a chunk that has
  gone; an asset none holds is a plain 404). The page talks to the connected
  server itself, over https/wss to its address, through the relay bridge when the
  server is reached by relay: every request, socket and server-served picture or
  frame is addressed to `window.patch.serverOrigin`, never to the app's own
  origin. The server answers the app's origin, `patch://app`, and no other, with
  cross-origin headers and its preflight; calls carry a bearer credential and no
  cookie, so nothing is sent with credentials. A server that cannot be reached
  fails the request as a network error, which the page reports as the server
  being unreachable, over the data it already holds. A web build missing from disk
  is a fault, said as one (the load diagnostic: "Patch's own screens are missing
  from this app or were changed").
- Checked every time it is read. Both copies are folders any program of the same
  person can write to, so each file is held to its listed sha256 as it is served,
  and a file that is not listed is not served. A downloaded version keeps the signed
  `release.json`, its signature and `web-bundle.json` beside its files, and its listing
  counts only when they verify against the project's key and name that version. The
  carried build's listing is written when the app is packaged, inside the app's
  archive (§ Desktop app hardening). A changed file is never shown: a downloaded
  version holding one is deleted, the window loads the carried build, and the next
  check downloads the version again. A version downloaded before the signed listing was
  kept is treated as not there, the same way.
- Older origins. Before `patch://app` the window's origin was a loopback port, or
  the server's own address, and storage belongs to an origin. An app opened for
  the first time since then takes its device key from whichever of those origins
  holds the newest credential (`10-auth.md` § On the desktop). It reads them
  through a hidden window that loads a blank page as that origin, so no port need
  be free and the server need not be reachable. The chat-list device copy and the
  feed position are not carried: the list starts empty and fills from the server.
- Published by the release. `web-bundle.json` is a release file naming every
  web file by size and sha256 with the version they belong to; the server serves
  it at `/api/desktop/web-bundle.json` beside the signed `release.json`, and the
  app takes it only after checking it against that (§ Release verification).
  `GET /api/web-bundle` (unauthenticated, like the update feed) tells the app
  the account's Update automatically switch and nothing about content. The files
  themselves are `/app/<path>`. A server that runs from the carried release
  (the Mac's own server) publishes nothing the app takes: it is the release the
  app carries.
- Downloaded whole. The shell checks at launch, hourly and when a page sees the
  server on another bundle. A newer version is fetched into a scratch folder, each
  file checked against the size and checksum the signed release gives it, and the folder
  renamed into place. A download that fails any check, or
  stops half way, leaves nothing behind and is reported as a failed check, never
  as up to date. A version is applied only when every file it names is present.
- Applied on restart, or when idle. Nothing runs from a download until it is
  applied. Restart applies it and reloads the windows. With Update automatically
  on it applies by itself once no window is focused and no call is live. The
  previous two versions stay on disk so open windows keep their chunks.
- Negotiated by the wire protocol. A bundle older than the server's
  `MIN_SURFACE_PROTOCOL` is refused at `hello` (`CLOSE_CLIENT_TOO_OLD`); the page
  asks the shell (`updateWebBundle`) to fetch and run the server's bundle, which
  reloads the window onto it. When the server's bundle is no newer than the one
  running, the page says the app itself needs updating. A bundle newer than the
  server's reads like any newer client: the compatibility contract
  (`03-wire-protocol.md`) is what keeps older supported clients working.
- Not in the bundle. Anything that needs new native code (a preload method, a new
  permission, a shell feature) still needs a new app build. A page uses such a
  feature only when the shell reports it, so an older shell with newer screens
  degrades by lacking the feature, never by failing.

A browser keeps loading `/app` from the server. So that an open tab is never left
without a chunk, the server answers a hashed asset from any release the install
still keeps (§ SPA cache headers above).

## Mobile updates (Android)

The phone updates the way the hosts and the desktop app do: from the server it
is paired to, which mirrors the GitHub release on the channel it follows. Nothing
reaches a phone that is not in a release, and a stable server's phones get only
stable code.

- Two kinds of update. A JS-only change ships over the air: no new APK, no
  reinstall. A native change (new module, permission, `app.config` plugin)
  bumps the app's `runtimeVersion` and needs a new APK,
  which the phone installs in place (below). An over-the-air update is only
  ever offered to a phone on its own runtime, so JS can never land on native
  code it needs and does not have.
- Built and signed in CI. The release workflow runs
  `expo export` for android (with this
  commit's version stamps, checked present in the bundle), then an Expo Updates
  manifest naming every file by its URL on the GitHub release. The release's
  sign job signs it with `PATCH_UPDATE_SIGNING_KEY`. The bundle and its assets become release files
  (`mobile-update-<md5>.<ext>`) beside `mobile-update.json`, the signed manifest.
  Promoting a release re-publishes the same files, so the signature still holds.
- Never backwards. A signed manifest stays signed, so a server, or anyone who
  can stand in for one, could offer an old one again. The phone therefore takes
  no update dated (`createdAt`, inside the signed bytes) before the bundle built
  into its APK, or before any update it has already been given, and never
  launches a stored one older than its APK's bundle. This holds with nothing yet
  launched, after pairing to another server, and after a new APK. It is native
  (`patches/expo-updates@58.0.23.patch`), so it protects APKs of runtime 0.3.22
  and later. Moving to a server on an older release leaves the phone on its own
  bundle until that server has something newer.
- Nor an older APK. The phone app's `versionCode` comes from the version being
  built (major·10,000,000 + minor·100,000 + commits, as the TV app's does), and
  Android refuses to install a lower one over a higher one. A development build
  is 1.
- Served by the server. The release mirror copies `mobile-update.json` (and not
  the files it names, which stay on the release). `GET /api/mobile/updates` is
  the update check (Expo Updates protocol v1, unauthenticated like the APK
  download): the signed manifest, relayed byte for byte with its
  `expo-signature`, to a phone on the same runtime; `204` to a phone on another
  runtime or already running it; `404` when nothing is published. The server
  cannot change what a phone runs — the manifest pins every file by hash and
  the app refuses a manifest not signed by the key behind its certificate —
  only whether it is offered.
- Pointed at by the app. The APK has no server address built in, so the app
  hands the paired server's `/api/mobile/updates` to expo-updates at runtime
  (`setUpdateURLAndRequestHeadersOverride`, which needs
  `disableAntiBrickingMeasures`; code signing is what makes that safe, and
  expo-updates still rolls back an update that crashes on launch). The
  override takes effect from the next launch, and nothing checks before a
  launch is using it: there is no native check on launch
  (`checkAutomatically: 'NEVER'`), and the app checks only once the override
  was in place when the launch began. A phone
  reached through the relay cannot use it — native code has no relay
  connection — and moves on by installing APKs; Settings → Updates says so. The
  server cannot hand such a phone the file either, so `android-latest.json` also
  names the release tag, and the phone downloads from that release over https:
  in the repository its own build names, and only the file named as its own APK
  (`patch-<version>.apk`; Patch Voice's, `patch-voice-app-<version>.apk`, from Patch Voice's own
  repository, `patch-hq/patch-voice`, named by its own sidecar).
- Checking. The app checks at launch, every 30 minutes and on every return to
  the foreground, and only downloads. NO automatic reload: expo-updates
  launches a downloaded bundle at the next cold start. The one reload is the user's: Settings →
  Updates → "Restart to update".
- A new APK. `android-latest.json` carries the APK's `runtimeVersion`. When it
  differs from the last one announced, the server sends the phone one silent
  push (`kind: 'app-update'`, never held back by presence); it records what it
  announced on disk, since it restarts itself to install the release that
  carries the news. A tap opens Settings → Updates and nothing else: the phone
  never downloads from an address a push carries, and Updates gets the build
  from the server. Install there downloads the APK inside the app, verifies it
  (below) and has Android install it (`REQUEST_INSTALL_PACKAGES`); Android asks
  the user to confirm, as it does for anything installed outside a store. The
  chat list shows an "Install Patch <version>" banner, and Settings → Updates an
  Install row, whenever the published APK is newer and on another runtime.
- The APK follows its release (§ Release verification), and the over-the-air update does not
  wait for it. A release that needs a new APK is announced when that APK lands, up to half an
  hour later on the dev channel. A stable release always has its own.
- Only a signed one. The version, and so which file it is and whether it is newer
  than the bundle running, comes from the server's signed `release.json`
  (`/api/desktop/release.json`, as for the desktop app). The file, just downloaded
  or already in the cache, must hash to what the manifest says before it is
  announced or installed; one that does not is deleted and the refusal shown.
  The install is a `PackageInstaller` session pinned to the package of the app the
  file was published as, so no file can add another app to the phone. The phone app
  installs Patch Voice by the same rules, against Patch Voice's own manifest
  (`voice-release.json`, below); it does not compare Patch Voice's version with its own, because
  they are separate apps, and Android itself refuses a lower `versionCode` over an installed one.
- Downloaded ahead of time. As soon as the app reads a published APK that needs
  installing (on launch, every half hour, on return to the foreground), it
  downloads it in the background into the cache (written as `.part`, renamed
  when whole), verifies it and posts one local notification per version, "Patch
  <version> is ready to install". Tapping it, or Install, installs the staged
  file with no further download. A failed background download is shown as an
  error and retried on the next read.
- Patch Voice (`07-voice-app.md` § Voice-only app) is built in its own repository on a pinned
  Patch, not by this release, and has releases, a manifest and over-the-air bundles of its own.
  Its repository hands over an unsigned release; the signing stays here
  (`.github/workflows/sign-voice.yml`): the workflow checks that what it was handed is that
  repository's release workflow on a commit of its main branch, that the APK is package
  `dev.patchhq.voice` with the `versionCode` of its version, and that the folder holds only a
  release's files, and that EVERY file it was handed has build provenance naming that workflow and
  commit (`gh attestation verify` on each, not the APK alone); signs the APK with the release key, whose certificate must be the one installed
  apps have (`release/android-certificate.sha256`); signs its bundle and its manifest; and
  publishes the result in `patch-hq/patch-voice`, tagged like this project's own. The job that
  holds the keys runs nothing that came from that repository, and before signing it holds the bundle
  manifest to the release: every file URL in it is this release's in `patch-hq/patch-voice`, each
  file it names is in the folder under the name its content gives, with the digest it states, and
  the folder holds no bundle file it does not name.
  - `voice-release.json` and `.sig` are signed with the project release key like `release.json`,
    and say `app: "patch-voice"`. Verification takes the app it expects, and refuses a manifest
    that says another: a release of one app is never taken for the other's, wherever it was found.
  - `voice-latest.json` says the version, file (`patch-voice-app-<version>.apk`), runtime, and the
    repository and tag that hold the APK. The name is Voice's alone: the copy carried in a Patch
    release for older installs is `patch-voice-<Patch's version>.apk`, and the two can never be the
    same file name, because Voice's version counts up from the Patch it is pinned to and can equal
    it. The Patch mirror refuses a release that holds a name of Voice's, and Voice's mirror writes
    only names on its own list (`voice-files.ts`), so neither can replace the other's file. Its
    release tag is `dev-<version>`, or `v<version>` once promoted; the sidecar may say either tag of
    its version, since it is built under the first and the same file is on both. A server mirrors the newest Voice release of the channel
    it follows (`voice-release-mirror.ts`), verifies the manifest, checks each file against its
    signed digest, refuses a version older than the one it serves, and that the sidecar, bundle and
    runtime all belong to that release and to Voice, then moves the files into place, the sidecar
    last. It touches nothing of this project's own release. On the stable channel it takes the
    newest `v<version>` release only when its manifest is signed as stable by both keys, as for Patch.
  - Stable. A development build becomes stable by `.github/workflows/promote-voice.yml`, the same
    approval (the `stable` environment) and the same stable signature as `promote.yml`: the checks
    run first and show the manifest to be signed, the environment's reviewer approves, the two keys
    sign it, and the same files are published again as `v<version>` in `patch-hq/patch-voice`
    (`scripts/promote-voice.mjs`). A Patch release is not made stable while the Patch Voice it
    carries is neither a stable one nor what the last stable Patch release carried
    (`scripts/check-voice-carried.mjs`, in `promote.yml`): promote Patch Voice first.
  - Its runtime version starts with `voice-`. `GET /api/mobile/updates` chooses the bundle by the
    runtime the phone reports: `voice-mobile-update.json` for a `voice-` runtime, `mobile-update.json`
    for any other. Each file is refused when its own runtime is on the wrong side of that prefix,
    so neither app can be offered the other's bundle, and a phone of either gets 204 for any
    runtime that is not its file's.
  - Its version is the Patch release it is pinned to, counted up by the commits of its repository
    (`<major>.<minor>.<Patch's n + commits>`), so the `versionCode` is never lower than that of a
    Patch Voice installed from before it was separate.
  - Patch Voice registers no push token, so it learns of a new APK only by reading its sidecar
    (on launch, every half hour, on return to the foreground) and shows the same install row,
    banner and notification, naming Patch Voice.
  - Copies of Patch Voice from before it was separate read `android-voice-latest.json` and
    `patch-voice-<this release's version>.apk` from THIS release, checked against `release.json`.
    Until they have moved, each release carries the newest Patch Voice under those names
    (`scripts/carry-voice.mjs`, from Voice's release, verified against the release key), and a
    release made before Patch Voice has one carries the last as before. The carried sidecar says
    the APK's real version, not the Patch release's (older installs decide by Patch's signed
    version and the runtime, so they are offered it once and not again), and a Voice whose
    `versionCode` is lower than the one already carried is refused. They see a newer build on
    a runtime of its own and offer to install it, and nothing in between changes what they run.
- The signing key. `PATCH_UPDATE_SIGNING_KEY` is in the password manager
  (`patch-update-signing-key`); its certificate ships in
  the app, valid to 2056. Losing the key means no
  installed app accepts another over-the-air update until it installs an APK
  carrying a new certificate.
- Push credentials, not updates. Notifications still go through Expo's push
  API, and that is the one thing the EAS project is for: the Firebase
  project's FCM V1 service-account key is uploaded to it once by the app
  publisher (`eas credentials`), which is what lets Expo deliver to the device.
  `google-services.json` stays committed so the native build links to that
  Firebase project; neither credential is read by the server.

## Version reporting

Patch ships four independently-deployable layers down unrelated delivery paths:
the server and web SPA (one installed release), the host (a per-OS artifact
each host self-updates to), the desktop shell (a packaged
Electron app on each Mac), and the Android app (APK + OTA). Any of them can be
left behind by a delivery that only touched the others, and the host layer can
differ from host to host.

Rules.

- Every layer is stamped. One source of truth yields
  `<major>.<minor>.<commit count>` plus a short git sha and build instant. The
  patch component is the commit count, so versions increase monotonically without
  manual bookkeeping — a hard requirement for electron-updater, which compares
  semver, not shas. The web build emits `dist/version.json`; the desktop build
  emits `dist/build-info.json`; the server release carries them in
  `build-info.json`; the host carries the
  same three stamped into its artifact and reports them on `host.host`; the APK
  inlines `EXPO_PUBLIC_PATCH_*`.
- Clients report themselves. The WS `hello` carries `clientVersion` plus
  optional `clientGitSha` / `clientBuiltAt`, recorded into presence. This is the
  only way to answer "what is my phone actually running?" — a published APK says
  nothing about whether a device installed it. For an OTA launch the mobile client
  reports the OTA bundle's creation time, not the APK's, so JS-only drift is
  visible too. The hello also carries `clientNativeVersion`, the installed app's
  own version (the APK's, the desktop shell's), which an OTA or web bundle update
  never changes, so a native-only fix can be told apart from a JS one. A browser
  and the voice device (which has no hello) report none.
- Chats read it only when allowed. `GET /api/presence`, behind `patch surfaces
list`, includes `build.nativeVersion` only while the account setting
  `shareAppVersions` (Settings → Devices → Chats, off by default,
  `patch settings set share-app-versions`) is on.
- `GET /api/version` (authed) reports every layer, each linked device, and any
  drift between them, with a remedy per item. It re-reads the mounted web-dist
  and downloads dir per request, so a check reflects the box as it is now.
  `/api/healthz` stays the public, minimal LB probe.
- Settings → Updates states whether Patch is up to date and offers a single
  Update control when it is not, plus Check now, the auto-update toggle and
  when it last checked. A Versions group states, for the Patch app (desktop
  shell only), the installed version and the latest available one
  ("Installed 0.1.317 · Latest 0.1.320"); on the phone a This phone row
  states the bundle it runs, the APK version under it and when that bundle
  first launched there (its last update); each host row likewise shows its
  installed version and, when it is behind, the latest (the server's version —
  hosts run in lockstep with it). The server's own version is on Settings → Server. The page shows no shas, drift detail or developer
  commands. Patch works out what is behind (hosts, drift, the app, the APK) and
  the one Update acts on it. Running chats never hold a host's update, so a host row has no waiting state and no
  force control. A failed read or failed shell check reads as
  "Couldn't check", never as up to date. `GET /api/version` still carries the
  full per-layer report for diagnostics.
- Unknown reads as unknown. An unstamped, missing or unreadable layer is
  reported as such. A malformed report is rejected at the client boundary so a partial response reaches the panel's error state
  instead of rendering as "all layers agree".
- A delivery that leaves the server inconsistent fails. Every path that
  changes what the server serves ends by asserting its own `/api/healthz` and `/app/version.json` report the same commit.
- The shell's updater must be able to explain itself. It
  names each condition that makes updates
  impossible — unpackaged build, no `app-update.yml` (a `--dir` build), a `0.0.0`
  version that always compares as newer, an adhoc signature macOS won't let
  Squirrel apply — and the panel shows it. Every check outcome, failures included,
  is recorded with a timestamp and persisted, so "nothing new" and "couldn't
  check" read as distinct states.
- A downloaded build is applied through the window's one prompt (§ One update
  switch). The close gesture that merely hides the main window
  (`05-surfaces.md` § Window chrome) must not absorb the relaunch, or the
  install reads as the window closing while the old build keeps running.
- A refused install is reported, never swallowed: an install that throws (a
  signature Squirrel won't apply) is recorded as a check failure verbatim on
  Settings → Updates and leaves the app running rather than half-quit.

Surface. Settings → Updates,
also reachable from the tray's right-click menu. Shows the up-to-date status,
last-checked, a Check now button and one Update control.

Desktop update feed. `electron-builder.yml` publishes with the `generic`
provider to `<public-url>/api/desktop/`; the release puts
`latest-mac.yml` + the `.zip` (+ `.blockmap`) and a `desktop-latest.json`
provenance sidecar into the box's downloads dir, served by the server's public
`/api/desktop/:name` route. The sidecar's `release` names the release the app
is complete for, whether built for it or carried forward unchanged;
`GET /api/desktop/status` answers `{ build, pending }`: `pending` while that
release is older than the one the server runs and the app's own run is going,
`failed` once that run ended without success. A publisher that omits `release` asserts nothing.

An app that runs its own server has no one else's feed to follow: that server is the release the
app carries. It reads the same files from the project's newest stable release on GitHub
(`releases/latest/download/`) and takes only one signed as stable (§ Release verification).

An app that cannot start never reaches the prompt that offers an update, and the fault may be one a
newer build has fixed. So before it says why, it looks for a newer build, from the server it had
reached or else from the project's stable release. When there is one it installs it and relaunches;
when there is none, or the check fails, it shows the error and quits. The order matters: on a Mac
the error box stops the app's network until it is answered.

## Desktop code signing

The Mac app is signed with the project's Apple Developer ID and notarised. Signing is what makes the update path work: the updater refuses to apply an update to an adhoc-signed app, and it requires that an update carry the same signer. The app is signed without `disable-library-validation`, so everything it loads must carry the same Team ID, and a signature without one (a self-signed certificate) is refused by the build. A publish refuses to proceed when the identity is missing or the built bundle is adhoc.

Certificate setup and the failure modes around it are in `docs/desktop-packaging.md`.

## Linux packages

The Linux desktop app comes two ways. The AppImage is the one that updates itself: electron-updater replaces the file from `latest-linux.yml`. The `.deb` (`Patch-<version>-amd64.deb`, package `patchhq`) exists to install the polkit policy that the device check needs (`10-auth.md` § Device check), and removes it with the package. It is built by `scripts/dist.cjs` in a run of its own, on a copy of the unpacked app, so that the AppImage and `latest-linux.yml` are what they would be without it; the feed names the AppImage alone. It is published with each Linux build, named in `desktop-linux-latest.json` as `deb`, carried with the AppImage when a release reuses the last Linux build, and on a stable release also published as `Patch-linux-amd64.deb`. A release from before it has none, and nothing fails for that.

An app installed from the `.deb` does not update itself and never asks for the administrator's password to do so. It checks the server's feed as the AppImage does. When a newer version is there, the updater state names it and gives `downloadUrl`, the server's copy of that version's `.deb`, which the person installs by hand.

## Desktop app hardening

A person gives the app their microphone, camera and Accessibility permissions, so no other program may run its own code as the app.

- The app is built on a supported Electron major (one of the latest three stable ones). The build asks the registry which those are and fails on an older one, or if it cannot ask.
- Electron fuses: `RunAsNode`, `NODE_OPTIONS` and the Node inspect arguments are off; embedded asar integrity validation and only-load-from-asar are on. The build reads the fuses back from the packaged app and fails on any that differs.
- Chromium's switches have no fuse: they open a debugging port, start the app's processes under another program, send its traffic through a proxy or log it. The packaged app reads what it was started with before Chromium acts on it, and with any switch but its own two it says it does not run with it and exits (`packages/desktop/src/shipped-app.ts`). On Linux it also takes the few that pick a keyring, a display or no sandbox. It reads its environment as strictly (`settleEnv`). On a Mac it keeps only what macOS gives an app it opens, sets `PATH` to the system's own folders and takes the login shell, the home folder and the temporary folder from the system, because a program it starts acts with the app's permissions. On Linux it drops only Patch's, Node's and the TLS key log's variables: the rest is the desktop's, and a program that sets that can load its own code into the app anyway (`LD_PRELOAD`). On both, the two variables that choose a global shortcut are the only ones of Patch's that do anything, and only for a key typing does not press (an F key, or one held with a modifier other than Shift). An app run from source takes all of them. So does a copy with the inspector fuse on, which is what the packaged-app tests drive; the build refuses to ship one.
- Because the app cannot be run as Node, it carries its own Node (a pinned nodejs.org build, checked against its published checksum) in its resources. That Node runs this computer's server, and on a Mac is signed with its own entitlements, without the microphone or camera.
- The Mac app needs macOS 13 or later. The update feed says so, so an older Mac is not offered an app it cannot start.

## Backup

- The key to `secrets.json` is not in the data directory (Keychain on a Mac, a systemd credential in `<home>/keys/` on Linux; 01-server.md § Settings), so a backup of `data/` alone holds the account's settings secrets and webhook secrets only in locked form. The server's own secrets still have a plain copy in `data/` (01-server.md § Starting with no settings), so keep a backup as private as the server. A server whose own key is missing does not start (same section), so a restore goes on a machine that has it. There is no command to export the key. Back up `data/` as before; `keys/` is useless on another machine, because a credential only decrypts on the machine and user that made it.
- `~/.patch-server/data` is the server's only stateful directory (`01-server.md` § Data folder), Patch's record of every chat included. Snapshot it off-host nightly (the reference deployment uses restic).
- The server takes no backups of its own. Snapshots that an earlier release's built-in backups made stay where they are, in `backups/` under each account folder (or the folder set for them), until someone removes them; they hold readable chats.
- Provider session files and project folders live on each host. Each host is backed up on its own; a server snapshot does not carry them, and a chat whose provider session is lost stays readable from the server's record.

## Website

The public website, https://patchhq.dev, is a static site in the repository,
published to GitHub Pages whenever it changes on main. Its download links point at the fixed asset names on the latest stable
release (`releases/latest/download/<name>`), so it never needs editing for a
release. The apex and `www` are DNS-only records on Cloudflare pointing at
GitHub Pages, which issues the certificate. Screenshots are the real web app,
captured from the dev harness.

## Cross-refs

- Server config knobs: `01-server.md`
- Host commands: `02-host.md`
