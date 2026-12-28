# Tech stack

Decisions made upfront so every group builds on the same ground. Anything not listed here defaults to "whatever is idiomatic for the chosen tool." Pin versions in `package.json` / `Cargo.toml` / `platformio.ini`; bump in dedicated PRs, not feature work.

## Languages

| Layer                                         | Language                                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------------------- |
| Server, host, CLI, web, mobile, desktop shell | TypeScript (strict mode, `noUncheckedIndexedAccess`)                                  |
| Voice device firmware                         | C / C++ on ESP-IDF                                                                    |
| Whisper local backend, Kokoro TTS             | Python sidecar processes (the upstream projects are Python — wrap, don't reimplement) |

No JavaScript files. No Rust on the Node side.

## Runtime / packaging

- Node.js LTS (current LTS at start of build; pinned in `.nvmrc` and shipped inside the host artifact).
- pnpm workspaces for the monorepo.
- Turborepo for task orchestration and caching across packages.
- TypeScript project references so cross-package types resolve without rebuilds.

### Two shipping shapes

- Server → a pure-JavaScript release, installed as an OS service by the operator on an always-on box or on a Mac (`11-deployment.md` § Server installation, § Server on a Mac).
- Host → native binary artifact per OS/arch. esbuild bundles the host to a single JS file, shipped alongside a pinned Node runtime and the platform's prebuilt native addons, installing on a host with no toolchain (`11-deployment.md` § Host installation).
  - Native addon: `onnxruntime-node` (Silero VAD), shipped per platform alongside the `silero_vad.onnx` weights it runs (~2 MB — the one model file in the artifact, so VAD works on every host with nothing downloaded). The host's native surface stays at this one addon; each additional native dependency multiplies the build matrix.
  - The agent backend, the large voice weights (Kokoro, local Whisper) and Python are provisioned on the host after install (`02-host.md`).
  - Signed with the project's signing identity; installs an OS service (launchd / systemd user unit).

## Server

- Fastify (HTTP + WebSocket via `@fastify/websocket`).
- pino for logging, JSON output, no pretty-print in production.
- zod for runtime schema validation at all external boundaries (HTTP, webhooks, WS frames). Schemas live in `packages/wire`.
- node-cron for the in-process cron scheduler — UTC only, TZ applied at parse/display.
- jose for EdDSA-JWT mint/verify; @noble/ed25519 for keypair operations.
- Expo's push API (`https://exp.host/--/api/v2/push/send`) for Android push fanout — a plain HTTP POST, no SDK dependency.
- @doist/todoist-api-typescript for Todoist.
- jsonata for filter evaluation.
- chokidar for the `/data/jobs/*.json` filesystem watch. `/data` is the server's volume, so the server owns this watch and pushes changes to the hosts (`01-server.md`).

## Host

- One adapter per provider (`02-host.md` § Provider adapters): the Agent Client Protocol for any ACP agent; @anthropic-ai/claude-agent-sdk for Claude Code, pointed at the host's own Claude Code install via `pathToClaudeCodeExecutable`, so a host runs the same `claude` the user runs; a managed Codex app-server process for Codex. Each turn runs under its own detached runner process (`02-host.md` § Host restarts).
- Loopback control HTTP via Fastify on a Unix domain socket at `~/.patch/host.sock`.
- MCP server (`patch-tools-server`) implemented with @modelcontextprotocol/sdk, launched per SDK query, communicates over UDS.
- Silero VAD via onnxruntime-node, reading `silero_vad.onnx` out of the host's own install directory (§ Two shipping shapes).
- Echo: no canceller on the host; each surface cancels its own speaker's echo (the OS on phone, web and desktop; the XMOS chip on the voice device).
- Kokoro and local Whisper are provisioned after install, per host (`02-host.md` § Optional components). The host creates the Python environment (uv) and downloads those weights on demand.
- Whisper backend is pluggable per the speech-to-text setting (`02-host.md` § Speech set-up):
  - `groq`: direct REST call to Groq's Whisper endpoint. Nothing to install.
  - `local`: spawn faster-whisper as a long-running Python sidecar (`uv run` → FastAPI, PCM in via WS, transcript out). Model: `medium.en`.
  - `parakeet`: NVIDIA Parakeet TDT v3 (int8) in-process on the CPU via `sherpa-onnx-node`; model dir in `PARAKEET_MODEL_DIR`. No quota, no network, punctuates itself. Dictation's `host` engine adds a streaming FastConformer transducer (`PARAKEET_STREAMING_MODEL_DIR`) in worker threads for the live words.
- Kokoro TTS as a long-running Python sidecar (same shape as faster-whisper). Streams 24 kHz mono.

## Wire protocol package (`packages/wire`)

- Pure TypeScript. No runtime dependencies beyond `zod`.
- Discriminated-union event types, encoded as JSON over WebSocket text frames.
- Per-chat monotonic `seq` numbered by the chat's host, idempotency key on inbound user input, history read from the server by position (`03-wire-protocol.md` § Chat history).
- Adopt happy-wire shapes where direct copy works; diverge where patch's needs differ (cross-chat tools, voice events, special-thread routing).

## Storage

Flat files and append-only logs, each account's in its own folder inside the server's data folder (`01-server.md` § Data folder):

- `/data/registry.json` — accounts and host keys. Single file. Atomic write via temp + rename.
- `/data/chat-logs/<chatId>.jsonl` — Patch's record of each chat, append-only, with large tool-result bodies under `/data/chat-logs/blobs` (`01-server.md` § Responsibilities).
- The chat index, each host's inbox (`/data/host-inbox/`), settings and encrypted secrets (`01-server.md` § Settings).
- `/data/jobs/*.json` — one file per job. Watched.
- `/data/fires/<fireId>.json` — fires still live: held, queued, waiting for a host, in flight or awaiting a script's result.
- `/data/runs/<jobId>.jsonl` — per-job run log.
- `/data/webhooks/<jobId>.jsonl` — per-job inbound webhook log.
- `/data/undelivered.jsonl` — failed notifications.
- `/data/broadcasts/<thread>.jsonl` — broadcast log per channel-mediating thread, written as the server routes each notify and read by the Manager host when the user replies (`09-notifications.md` § The broadcast log).
- `~/.patch/chats/<chatId>/` — host-managed per-chat state (host-local, not under `/data`): `meta.json` (chat metadata), `seq` (the persisted sequence counter) and `wake.json` (a pending self-wake), per `02-host.md`.
- `~/.patch/outbox/` — the host's outbox, kept until the server acknowledges it (`02-host.md` § Host outbox).

A host-local file is written and read by the same host. Anything one host writes and another reads is server state under `/data`.

The provider's own session stays on the host in the provider's format and is not read for display (`principles.md` § History ownership).

No SQLite or other database.

## Web SPA (`packages/web`)

- Vite + React 19 + TypeScript.
- React Router v7 (SPA mode, no SSR).
- Zustand for state. One store per concern (chats, presence, voice, ui).
- TanStack Query for server-state caching where REST is involved (history pagination, jobs CRUD). WebSocket events update the cache directly.
- Tailwind CSS v4 for styling. Design tokens from `design/hi-fi-tokens.css` lifted into `tailwind.config.ts`.
- CodeMirror 6 for the embedded editor.
- Fraunces, Figtree (with Inter as the metrics-compatible fallback) and JetBrains Mono via `@fontsource` packages, self-hosted.
- Vitest for unit tests, Playwright for e2e.

## Desktop shell (`packages/desktop`)

- Electron + electron-builder.
- Loads the web SPA build directly (file:// in production, dev-server URL in dev).
- Native menu-bar / tray via Electron's `Tray` API.
- Global hotkey (⌃Space) via Electron's `globalShortcut`.
- Native OS notifications via Electron's `Notification`.
- electron-updater against the server's `generic` feed for self-update; builds are signed with a self-signed identity, which is what makes that update path work (`11-deployment.md` § Desktop code signing). Notarisation stays off.
- macOS only.

## Terminal CLI (`packages/cli`)

- Node.js, single binary via pkg (chosen for maturity and ws/onnxruntime-node binding compatibility; bun-compile output is larger and has worse native-module support for our deps).
- Ink for the TUI rendering (React for terminal — same mental model as the web SPA).
- commander for subcommand parsing.
- ws for the WebSocket client.

## Mobile (`apps/mobile`)

- Expo SDK 58, React Native 0.88 (New Architecture), TypeScript.
- Android; iOS is built in CI for TestFlight (`docs/ios.md`).
- expo-router for navigation.
- Zustand for state (same as web).
- react-native-mmkv 4 for local persistence, encrypted; expo-secure-store keeps its key in Android Keystore (`10-auth.md` § Renewal).
- expo-notifications for the Expo push token, local notification channels, and call/message handling.
- react-native-callkeep + a custom Expo config plugin for Android `ConnectionService` (Manager incoming-call UI).
- expo-audio for voice-note recording and microphone permissions; voice calls use Patch's own native audio modules.
- expo-updates for JS-only over-the-air delivery, signed in CI and served by the paired server (`11-deployment.md` § Mobile updates); a native `PackageInstaller` module to install a new APK in place.
- The Android project is committed (generated by `expo prebuild`, see `apps/mobile/plugins`); build with `cd android && ./gradlew assemblePatchRelease assembleVoiceRelease` (two product flavours, `patch` and `voice`; APKs in `app/build/outputs/apk/<flavour>/release/`). The APK is installed via `adb install` or sideload; no Play Store distribution.

## Voice device firmware

- ESP-IDF (Espressif's official C/C++ framework). Not Arduino, not ESPHome — we need direct control of the audio pipeline and WSS.
- microWakeWord as the on-device wake-word engine (it's the same one Home Assistant uses; ships as TFLite Micro models).
- esp_websocket_client for the control + audio WSS.
- esp_codec_dev for the I2S audio path (INMP441 mic, MAX98357A speaker).
- OTA via esp_https_ota pulling signed images from the patch server.
- Build + flash via ESP-IDF + idf.py (no PlatformIO — keep the toolchain official).

## Auth crypto

- Ed25519 keypair as the user identity (private key on first surface, public key as account ID).
- EdDSA-JWT (RFC 8037) for surface credentials.
- HMAC-SHA256 for webhook signature schemes (custom + GitHub + Stripe variants).
- All crypto via @noble/ed25519 + @noble/hashes + jose. No `node:crypto` Ed25519 (less portable).

## Deployment

- The server installs as a release with its own OS service, and the host as its own artifact on each machine (§ Two shipping shapes, `11-deployment.md`).
- Caddy as the reverse proxy (auto-TLS via Let's Encrypt). Terminates TLS and reverse-proxies everything to the server, which itself serves the web SPA at `/app` and the desktop feed at `/api/desktop/...`.
- Releases are built and published by CI; every client takes them from its server (`11-deployment.md` § Deploy guide). Host-specific delivery (to a remote box / phone) lives in git-ignored `scripts/local/`.
- Backups: restic nightly on the server's data folder to off-host object storage (`11-deployment.md` § Backup).

## Testing

Which layer a test belongs to is decided by `19-testing.md`. This section is only the tools each layer uses.

- Vitest for every package that can carry its dependency footprint: server, host, wire, auth, web, mobile. A root config with project-per-package config.
- The Node runtime's own test runner for the CLI and the desktop shell. Both discover tests by pattern.
- Playwright for the browser layer, driven against the component dev harness rather than a booted stack, so a layout regression is caught without a server in the picture.
- Maestro for the Android surface layer. It drives a plain debug or release build with no native instrumentation and no separate instrumented build, grants permissions on launch, emits JUnit XML, and exits non-zero on failure. It drives the whole device, so it can see the notification shade and the native incoming-call screen, which is what the voice surface needs and what a grey-box driver scoped to the app's own view tree cannot reach.
- The Android emulator needs hardware virtualisation, so the surface layer runs only on a host exposing a KVM device. The deployment box does not.

## Tooling

- eslint (flat config) + @typescript-eslint + eslint-plugin-react + eslint-plugin-react-hooks.
- prettier (zero-config, defaults except `singleQuote: true`, `printWidth: 100`).
- simple-git-hooks + lint-staged for pre-commit.
- changesets for versioning across the monorepo.
