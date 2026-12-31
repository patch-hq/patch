// End-to-end test harness — REAL server + REAL host over REAL WebSockets.
//
// WHY: Patch chats keep getting "stuck with no response and no error" in
// production. Every other test mocks the network or host seam, so a turn that
// never completes — or a host link that drops mid-turn — is structurally
// invisible. This harness boots the ACTUAL Fastify server and the ACTUAL
// `Daemon` connected by the ACTUAL `serverLink` WebSocket client, and drives
// every chat mode through the full round trip. The ONLY mock is the SDK backend
// (so turns complete deterministically without hitting Anthropic).
//
// The real path exercised is:
//   surface WS client (WireTestClient)
//     → server /ws hub (InboundHostLink)
//       → server ↔ host serverLink WS (REAL createServerLink)
//         → REAL Host (chatRunner)
//           → mock SDK backend (scripted reply, real JSONL for replay)
//         ← back out to the surface WS
//
// This is NOT the in-memory `link.emit` shortcut some existing tests use — the
// server's InboundHostLink accepts a genuine authenticated host socket and
// the host dials in with a real Ed25519 daemonKey, exactly like production
// (packages/host/src/index.ts). The host-side frame routing below mirrors
// index.ts's onFrame / onAuthed / emit closures faithfully.

import { HOST_REQUIRED } from '../helpers/host-required.js';
import * as nodeFs from 'node:fs';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import pino from 'pino';
import { generateUserKeypair, mintSurfaceCredential, mintDaemonKey } from '@patch/auth';
import { WireTestClient } from '@patch/wire/test-client';
import type { WireEvent, ChatErrorCode, ChatMessageEvent, ChatErrorEvent } from '@patch/wire';
import { Daemon } from '../../../host/src/chatRunner.js';
import { patchHomeOf } from '../../../host/src/meta.js';
import { CallRegistry } from '../../../host/src/calls/callRegistry.js';
import { CallStore } from '../../../host/src/calls/callStore.js';
import { ChatNotFoundError, FolderNotFoundError } from '../../../host/src/chat/errors.js';
import { AttachmentChatNotFoundError } from '../../../host/src/chatAttachments.js';
import { createMetaStore } from '../../../host/src/meta.js';
import type { BrowserManager } from '../../../host/src/browser.js';
import { chatInputToSendOptions } from '../../../host/src/sendOptions.js';
import { chatFrames, createChatCommands } from '../../../host/src/link/chatCommands.js';
import {
  createMockSdkBackend,
  type MockSdkBackend,
} from '../../../host/src/providers/claude/mock.js';
import { withSessions } from '../../../host/test/support/sessions.js';
import { type SdkBackend } from '../../../host/src/sdkBackend.js';
import { createClaudeSessionProbe } from '../../../host/src/history.js';
import { createServerLink, type ServerLink } from '../../../host/src/serverLink.js';
import { Outbox } from '../../../host/src/outbox.js';
import { InboxCursor } from '../../../host/src/inboxCursor.js';
import { describeHost } from '../../../host/src/host.js';
import { ensureSpecialThread } from '../../../host/src/specialThreads.js';
import { handleGoalDraftRequest } from '../../../host/src/link/surfaceRequests.js';
// J1: the REAL host files handler (server↔host file-content round-trip was
// previously untested end-to-end — see files.e2e.test.ts). `handleFileOpRequest`
// is its destructive sibling (create / rename / delete — file-ops.e2e.test.ts).
import { handleHostFilesRequest } from '../../../host/src/hostFiles/handler.js';
import { OpenFiles } from '../../../host/src/hostFiles/openFiles.js';
import { buildAll, type BuiltApp } from '../../src/app.js';
import { Registry } from '../../src/registry.js';
import { fakeAccountService, withAvailability } from '../../../host/src/testingAccountService.js';

const silent = pino({ level: 'silent' });
const unwiredPeek = (): never => {
  throw new Error('the e2e host reads no chat through the server');
};

/** Poll `pred` until true or reject after `timeoutMs`. Deterministic waiter. */
export async function until(
  pred: () => boolean | Promise<boolean>,
  timeoutMs: number,
  label: string,
): Promise<void> {
  const start = Date.now();
  while (!(await pred())) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`until(${label}): condition not met within ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

export interface HarnessOptions {
  /**
   * Leave the host outbox's per-event fsync out. The outbox syncs every append
   * by design; macOS makes each one a full-disk flush (~5ms), so a test that
   * seeds thousands of entries cannot finish. Durability has its own tests.
   */
  unsyncedOutbox?: boolean;
  /** Shorten the server queue's stuck threshold and sweep (ms) so a stuck message shows within a test. */
  /**
   * Working window (ms) the mock SDK holds a turn `running` after emitting its
   * content, before returning. Gives a real in-flight window for queueing /
   * stop / mid-turn-drop scenarios. Abortable (stop unwinds it). Default 0.
   */
  turnDelayMs?: number;
  /**
   * Stub title summariser (spec/04 § Name). Injected directly into the host —
   * it NEVER touches the mock SDK queue, so it can't interfere with enqueued
   * turn scripts. Defaults to a counting stub returning `AI: <first msg>`.
   */
  generateTitle?: (input: {
    chatId: string;
    userMessage: string;
    folder: string;
  }) => Promise<string | null>;
  /**
   * Stub transcriber for the voice-note path. Replaces Whisper (we NEVER call
   * real Whisper). Given the uploaded clip bytes + format, returns the
   * transcript the server then injects as a chat.input. Default echoes a fixed
   * transcript.
   */
  transcribe?: (audio: Buffer, format: string) => Promise<string>;
  /**
   * Host serverLink reconnect backoff. Short by default so reconnect
   * scenarios resolve fast + deterministically (no arbitrary sleeps).
   */
  hostBackoffMs?: readonly number[];
  /** How long a call whose line is lost waits to be redialled, and how long an agent's call rings (ms). */
  calls?: { resumeWindowMs?: number; ringMs?: number };
  /** Bootstrap the special threads (thread_manager etc.) on the host. */
  specialThreads?: boolean;
  /**
   * Wrap the main host's mock SDK backend, to script what the provider does
   * (refuse a turn with a limit, hold one open). The mock stays the only mock.
   */
  wrapSdk?: (mock: MockSdkBackend) => Pick<SdkBackend, 'run'>;
  /** The main host refuses every spawn it is asked for, as a host with no model list does. */
  refuseSpawn?: { code: ChatErrorCode; message: string };
  /**
   * The main host's browser, in place of the real Chromium (which on a Mac takes
   * over the screen). Only for tests of what the host does around a hand-off.
   */
  browser?: BrowserManager;
}

export interface E2EHarness {
  /** ws://127.0.0.1:<port> */
  wsUrl: string;
  /**
   * The host this harness registered and boots its host as. Every
   * host-addressed request a test makes must name THIS id — the server refuses
   * one it has not registered (spec/04 § Spawn).
   */
  hostId: string;
  /** http://127.0.0.1:<port> */
  httpBase: string;
  port: number;
  built: BuiltApp;
  registry: Registry;
  daemon: Daemon;
  link: ServerLink;
  sdk: MockSdkBackend;
  /** The primary host's calls (no audio sessions: direct calls and ringing ones). */
  calls: CallRegistry;
  user: { publicKey: string; privateKey: string };
  /** A real project folder that exists on disk (canonical realpath). */
  folder: string;
  /** Host's Claude-projects root (where the mock writes JSONL for replay). */
  claudeRoot: string;
  /** Host's `~/.patch` root — chat meta lives at chats/<chatId>/meta.json. */
  patchHome: string;
  /** Count of stub-title invocations (mode 13). */
  titleCalls(): number;
  /** Mint a fresh surface JWT and register the surface. */
  mintSurface(surfaceId: string): Promise<string>;
  /** Connect a surface WS client, complete the hello, and wait for auth.ok. */
  connectSurface(surfaceId: string): Promise<WireTestClient>;
  /**
   * Drop the host's serverLink socket WITHOUT stopping the host — the real
   * spec/12 "host → server disconnect" path. The host stays alive and its
   * reconnect loop fires. Returns true if a live socket was dropped.
   */
  dropHostLink(): boolean;
  /** Wait until the server sees the host link online. */
  waitHostOnline(timeoutMs?: number): Promise<void>;
  /** Wait until the server sees the host link offline. */
  waitHostOffline(timeoutMs?: number): Promise<void>;
  /**
   * Simulate an in-transit LOSS of the next inbound `chat.input` carrying this
   * `localId` — the frame reaches the host's serverLink but is swallowed
   * before `daemon.intake.sendInput`, so the host never records or runs it. Models
   * the two holes spec/12 § Guaranteed input delivery closes: a link FLAP (a
   * frame handed to a socket that dies before the host reads it — never
   * buffered) and a SERVER RESTART (the buffered copy flushed to the host but
   * lost). One-shot per call: only the first matching delivery is dropped, so a
   * subsequent redelivery of the same localId gets through. The surface's
   * pending-timeout retry (same localId) is what heals it; the host dedups so
   * the eventual delivery runs exactly once.
   */
  dropNextInput(localId: string): void;
  /** Every `chat.input` frame that reached the primary host's link, in arrival order (a redelivery is a second frame). */
  inputsReceived: Array<
    Pick<
      Extract<WireEvent, { type: 'chat.input' }>,
      'chatId' | 'localId' | 'message' | 'attachments' | 'branchId'
    >
  >;
  /**
   * Register and boot another REAL host against the same server (its own
   * `~/.patch`), for scenarios that span hosts — replacing one. Resolves once
   * the server sees it online.
   */
  addHost(hostId: string): Promise<E2EHost>;
  /** From now on this host swallows every `call.take`, as one that hangs would. */
  ignoreCallTakes(hostId: string): void;
  /**
   * Restart the main host in place: its link closes and its host shuts down,
   * then a new host boots on the same `~/.patch` and hydrates from it, as after
   * a self-update. `daemon`, `link` and `sdk` are the new host's afterwards.
   * Resolves once the server sees it online again.
   */
  restartHost(): Promise<void>;
  close(): Promise<void>;
}

/** One booted host. */
export interface E2EHost {
  hostId: string;
  daemon: Daemon;
  link: ServerLink;
  sdk: MockSdkBackend;
  calls: CallRegistry;
  patchHome: string;
  /** Stop it: its link closes for good (no reconnect) and its host shuts down. */
  close(): Promise<void>;
}

/**
 * Boot the whole stack. Returns once the host serverLink is authenticated
 * (the server reports the link online), so tests never race the handshake.
 */
export async function startHarness(opts: HarnessOptions = {}): Promise<E2EHarness> {
  const dataDir = mkdtempSync(join(tmpdir(), 'patch-e2e-data-'));
  const patchHome = mkdtempSync(join(tmpdir(), 'patch-e2e-home-'));
  const claudeRoot = mkdtempSync(join(tmpdir(), 'patch-e2e-claude-'));
  // Canonicalise: the host realpathSync-es every spawn folder so the SDK's
  // transcript dir + the HistoryReader's encoded-folder lookup stay in lockstep
  // (macOS /tmp → /private/tmp). Replay depends on this.
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-e2e-folder-')));
  mkdirSync(folder, { recursive: true });

  const user = generateUserKeypair();

  // ---- Registry: account + host key + a default surface ----
  const registry = Registry.load(dataDir);
  registry.bootstrapAccount({ keypair: user });
  const hostId = 'daemon-e2e-1';
  registry.setDaemonKey({
    hostId,
    publicKey: user.publicKey,
    issuedAt: Math.floor(Date.now() / 1000),
  });

  // ---- Server (REAL InboundHostLink — no hostLink injected) ----
  const built = await buildAll({
    registry,
    logger: false,
    hostAway: { graceMs: 0 },
  });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as AddressInfo;
  const port = addr.port;
  const wsUrl = `ws://127.0.0.1:${port}`;
  const httpBase = `http://127.0.0.1:${port}`;

  // ---- Host: REAL Host + mock SDK backend ----
  let titleCalls = 0;
  const generateTitle =
    opts.generateTitle ??
    (async (input: { userMessage: string }) => {
      titleCalls++;
      return `AI: ${input.userMessage.slice(0, 20)}`;
    });
  const wrappedTitle = async (input: {
    chatId: string;
    userMessage: string;
    folder: string;
  }): Promise<string | null> => {
    if (!opts.generateTitle) return generateTitle(input);
    titleCalls++;
    return opts.generateTitle(input);
  };

  const transcribe =
    opts.transcribe ?? (async (_audio: Buffer, _format: string) => 'transcribed voice note');

  /**
   * Boot one REAL host against this server: its own `~/.patch`, Claude
   * projects root, mock SDK and serverLink, routed exactly as the primary.
   */
  async function bootHost(id: string): Promise<E2EHost> {
    const hostHome = id === hostId ? patchHome : mkdtempSync(join(tmpdir(), 'patch-e2e-home-'));
    const hostClaudeRoot =
      id === hostId ? claudeRoot : mkdtempSync(join(tmpdir(), 'patch-e2e-claude-'));
    const openFiles = new OpenFiles(id);
    const hostSdk = createMockSdkBackend({
      claudeProjectsRoot: hostClaudeRoot,
      ...(opts.turnDelayMs !== undefined ? { turnDelayMs: opts.turnDelayMs } : {}),
    });
    const metaStore = createMetaStore(hostHome);
    // Forward-declared so `emit` (built before `hostLink`) can route through it.
    let hostLink: ServerLink;
    const emit = (event: WireEvent): void => {
      hostLink.send(event);
    };

    const calls = new CallRegistry({
      store: new CallStore(join(hostHome, 'calls.json'), silent),
      logger: silent,
      emit,
      lines: { close: () => undefined, has: () => false, unspoken: () => '' },
      ...(opts.calls?.resumeWindowMs !== undefined
        ? { resumeWindowMs: opts.calls.resumeWindowMs }
        : {}),
      ...(opts.calls?.ringMs !== undefined ? { ringMs: opts.calls.ringMs } : {}),
    });
    calls.restore();

    const hostDaemon = new Daemon({
      hostId: id,
      metaStore,
      sdkBackend: opts.wrapSdk && id === hostId ? withSessions(opts.wrapSdk(hostSdk)) : hostSdk,
      sdkBackendKind: 'mock',
      ...withAvailability(fakeAccountService()),
      sessionProbe: createClaudeSessionProbe({ claudeProjectsRoot: hostClaudeRoot }),
      emit,
      logger: silent,
      generateTitle: wrappedTitle,
      ...(opts.browser && id === hostId ? { browser: opts.browser } : {}),
      goalModel: () => 'judge-model',
    });
    hostDaemon.startup.hydrate();

    if (opts.specialThreads && id === hostId) {
      ensureSpecialThread(
        {
          // The special threads live under the host's `~/.patch` (spec/06 § Where
          // special threads run), not under the project folder — same `patchHome`
          // the MetaStore is built on, so meta and folders agree.
          patchHome: hostHome,
          metaStore,
          chatState: hostDaemon.chatState,
          now: () => Date.now(),
          logger: silent,
          permissionModeDefault: hostDaemon.permissionMode.default(),
        },
        'thread_manager',
      );
    }

    const daemonKey = await mintDaemonKey({
      userPrivateKey: user.privateKey,
      hostId: id,
      label: 'e2e',
    });

    hostLink = createServerLink({
      url: `${wsUrl}/ws`,
      daemonKey,
      outbox: new Outbox({
        path: join(hostHome, 'outbox.jsonl'),
        logger: silent,
        ...(opts.unsyncedOutbox ? { fs: { ...nodeFs, fsyncSync: () => undefined } } : {}),
      }),
      inbox: new InboxCursor(join(hostHome, 'inbox.json')),
      clientVersion: '1',
      logger: silent,
      backoffSchedule: opts.hostBackoffMs ?? [25, 50, 100, 200],
      onAuthed: (send) => {
        // Mirror index.ts onAuthed: seed the server's ChatRegistry with every
        // currently-known chat so its `chat.state` gate admits them after a
        // (re)connect (Group 8 fix, DX-M1).
        for (const state of hostDaemon.chatState.list()) {
          send({ type: 'chat.spawned', hostId: id, chatId: state.chatId, folder: state.folder });
          // The host's full frame, as index.ts's `announceChat` sends it: a
          // hand-picked subset forgets what it leaves out (a held turn's limit).
          const stateEvent = hostDaemon.stateEvent.build(state.chatId);
          if (stateEvent) send(stateEvent);
        }
        send(hostDaemon.hostFacts.snapshot());
        send({ type: 'call.set', hostId: id, records: calls.snapshot() });
        // Mirror index.ts's self-description, for the capabilities the server
        // gates frames on (spec/03 § host.host).
        send(
          describeHost({
            hostId: id,
            hostName: id,
            ...HOST_REQUIRED,
            hostVersion: '1',
            screenMode: 'ask',
            updateAvailable: false,
            permissionModeDefault: 'default',
            backends: [],
            components: [],
            voiceLocal: { whisper: false, parakeet: false, kokoro: false },
            voiceCatalog: {},
            autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
          }),
        );
        // …and closes the burst with folders.list, which is what tells the
        // server this host's chat list is complete (unknown-chat.ts).
        send({ type: 'folders.list', hostId: id, roots: [], recent: [] });
      },
      onFrame: (event, send) => {
        if (event.type === 'patch.host_files.open') {
          openFiles.set(event.paths, send);
          return;
        }
        // Flap / server-restart loss simulation: swallow the frame before the
        // host acts on it, so the host never records the localId nor runs the
        // turn (see `dropNextInput`). One-shot per registered localId.
        if (event.type === 'chat.input' && dropNextInputLocalIds.has(event.localId)) {
          dropNextInputLocalIds.delete(event.localId);
          return;
        }
        if (event.type === 'chat.input') {
          const { chatId, localId, message, attachments, branchId } = event;
          inputsReceived.push({ chatId, localId, message, attachments, branchId });
        }
        if (event.type === 'call.command') return calls.command(event);
        if (event.type === 'call.surface_gone') return calls.surfaceGone(event.surfaceId);
        if (event.type === 'chat.call_request') return calls.ring(event);
        if (event.type === 'call.release') return void calls.release(event.callId);
        if (event.type === 'call.take') {
          if (takesNoCalls.has(id)) return;
          const answer = { type: 'call.take.response', requestId: event.requestId } as const;
          try {
            const record = calls.take(event.record, event.chatId, event.holder);
            return void send({ ...answer, ok: true, record });
          } catch (err) {
            const { message } = err as Error;
            return void send({ ...answer, ok: false, error: { code: 'refused', message } });
          }
        }
        if (event.type === 'patch.call_action') {
          const callId = calls.directCallOn(event.targetChatId);
          if (callId !== undefined) calls.end(callId, 'ended_by_agent');
          return void send({
            type: 'patch.call_action.response',
            requestId: event.requestId,
            ok: true,
            outcome: callId === undefined ? 'no_call' : 'ended',
          });
        }
        if (event.type === 'chat.spawn_request' && opts.refuseSpawn && id === hostId) {
          send({
            type: 'chat.error',
            chatId: event.chatId ?? 'pending-spawn',
            error: opts.refuseSpawn,
            seq: hostDaemon.events.allocErrorSeq(event.chatId ?? 'pending-spawn'),
          });
          return;
        }
        routeInboundFrame(event, hostDaemon, transcribe, send);
      },
      // Mirror index.ts: the state a person's change made, said once the position counts as applied.
      onPersonChangeApplied: (event) => {
        const { chatId } = event as { chatId: string };
        if (hostDaemon.chatState.get(chatId)) hostDaemon.emitState(chatId);
      },
      // The server resolves in-flight chats on its own onStatus.
      onDisconnected: () => openFiles.clear(),
    });
    hostLink.start();
    return {
      hostId: id,
      daemon: hostDaemon,
      link: hostLink,
      sdk: hostSdk,
      calls,
      patchHome: hostHome,
      async close(): Promise<void> {
        calls.close();
        await hostLink.close().catch(() => undefined);
        hostDaemon.shutdown();
        if (id !== hostId) {
          rmSync(hostHome, { recursive: true, force: true });
          rmSync(hostClaudeRoot, { recursive: true, force: true });
        }
      },
    };
  }

  // localIds whose next inbound `chat.input` delivery is swallowed at the
  // host's serverLink (models flap/server-restart loss — see `dropNextInput`).
  const dropNextInputLocalIds = new Set<string>();
  const inputsReceived: E2EHarness['inputsReceived'] = [];
  /** Hosts that never answer a `call.take`. */
  const takesNoCalls = new Set<string>();
  let primary = await bootHost(hostId);
  const { daemon, link, sdk } = primary;
  const extraHosts: E2EHost[] = [];

  const harness: E2EHarness = {
    wsUrl,
    hostId,
    httpBase,
    port,
    built,
    registry,
    daemon,
    link,
    sdk,
    calls: primary.calls,
    user,
    folder,
    claudeRoot,
    patchHome,
    titleCalls: () => titleCalls,
    async mintSurface(surfaceId: string): Promise<string> {
      registry.upsertSurface({
        surfaceId,
        surfaceKind: 'web',
        label: 'browser',
        issuedAt: Math.floor(Date.now() / 1000),
      });
      return mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId,
        surfaceKind: 'web',
        label: 'browser',
      });
    },
    async connectSurface(surfaceId: string): Promise<WireTestClient> {
      const jwt = await this.mintSurface(surfaceId);
      const client = new WireTestClient({
        url: `${wsUrl}/ws`,
        clientType: 'surface-web',
        auth: jwt,
      });
      await client.connect();
      await client.waitFor('auth.ok', undefined, 5000);
      return client;
    },
    dropHostLink(): boolean {
      return harness.link.dropLink();
    },
    async restartHost(): Promise<void> {
      await primary.close();
      await until(() => built.hostLink.status() === 'offline', 5000, 'host gone');
      primary = await bootHost(hostId);
      harness.daemon = primary.daemon;
      harness.link = primary.link;
      harness.sdk = primary.sdk;
      harness.calls = primary.calls;
      await until(() => built.hostLink.status() === 'online', 5000, 'host back');
    },
    async waitHostOnline(timeoutMs = 5000): Promise<void> {
      await until(() => built.hostLink.status() === 'online', timeoutMs, 'host online');
    },
    async waitHostOffline(timeoutMs = 5000): Promise<void> {
      await until(() => built.hostLink.status() === 'offline', timeoutMs, 'host offline');
    },
    dropNextInput(localId: string): void {
      dropNextInputLocalIds.add(localId);
    },
    inputsReceived,
    ignoreCallTakes(id: string): void {
      takesNoCalls.add(id);
    },
    async addHost(id: string): Promise<E2EHost> {
      registry.setDaemonKey({
        hostId: id,
        publicKey: user.publicKey,
        issuedAt: Math.floor(Date.now() / 1000),
      });
      const added = await bootHost(id);
      extraHosts.push(added);
      await until(() => built.hostLink.isOnline(id), 5000, `${id} online`);
      return added;
    },
    async close(): Promise<void> {
      for (const extra of extraHosts) await extra.close();
      await primary.close();
      await built.app.close().catch(() => undefined);
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(patchHome, { recursive: true, force: true });
      rmSync(claudeRoot, { recursive: true, force: true });
      rmSync(folder, { recursive: true, force: true });
    },
  };

  await harness.waitHostOnline();
  return harness;
}

/**
 * Faithful subset of packages/host/src/index.ts's onFrame routing: translate
 * inbound server WS frames into Host action calls, and service the two RPCs
 * the chat modes exercise (attachment store, voice-note transcribe).
 */
function routeInboundFrame(
  event: WireEvent,
  daemon: Daemon,
  transcribe: (audio: Buffer, format: string) => Promise<string>,
  send: (e: WireEvent) => void,
): void {
  switch (event.type) {
    case 'patch.attachment.store_request':
      handleAttachmentStore(event, daemon, send);
      return;
    case 'patch.voice_note.transcribe_request':
      void handleVoiceNote(event, transcribe, send);
      return;
    case 'patch.host_files.request':
      void handleHostFilesRequest(event, send, silent, event.hostId, {
        patchHome: patchHomeOf(daemon.metaStore),
        projects: () => [],
        recentChanges: () => daemon.agentChanges.list(),
        changed: () => {},
        saved: (path, before, after) => daemon.userEdits.noteSaved(path, before, after),
      });
      return;
    case 'patch.goal_draft.request':
      // The goal "Snooze until complete" offers: the REAL host handler.
      void handleGoalDraftRequest(event, daemon, send, silent);
      return;
    case 'chat.queue_held':
      daemon.pending.setQueueHeld(event.chats, event.complete === true);
      return;
    case 'chat.focus_change':
      // Focus-follow routing (voice sessions) is not exercised in these chat
      // modes — the audio stack isn't booted. No-op, same as a host with no
      // open voice session.
      return;
    default:
      void handleServerEvent(event, daemon, send);
  }
}

/** Mirror of index.ts handleServerEvent (chat control-plane actions). */
async function handleServerEvent(
  event: WireEvent,
  daemon: Daemon,
  send: (e: WireEvent) => void,
): Promise<void> {
  const evChatId =
    'chatId' in event && typeof (event as { chatId?: unknown }).chatId === 'string'
      ? (event as { chatId: string }).chatId
      : undefined;
  try {
    switch (event.type) {
      case 'chat.spawn_request':
        await daemon.spawner.spawn({
          folder: event.folder,
          ...(event.prompt !== undefined ? { prompt: event.prompt } : {}),
          ...(event.name !== undefined ? { name: event.name } : {}),
          ...(event.chatId !== undefined ? { chatId: event.chatId } : {}),
          ...(event.localId !== undefined ? { localId: event.localId } : {}),
          ...(event.model !== undefined ? { model: event.model } : {}),
          ...(event.permissionMode !== undefined ? { permissionMode: event.permissionMode } : {}),
          ...(event.hidden === true ? { hidden: true } : {}),
        });
        return;
      case 'chat.input':
        // The host's own frame conversion, so a queued turn keeps its trigger and origin.
        await daemon.intake.sendInput(chatInputToSendOptions(event));
        return;
      case 'chat.stop_request':
        await daemon.stopChat(event.chatId, 'user');
        return;
      case 'chat.promote_request':
        await chatFrames[event.type](createChatCommands(daemon, silent), event);
        return;
      case 'chat.unqueue_request':
        await chatFrames[event.type](createChatCommands(daemon, silent), event);
        return;
      case 'chat.edit_queued_request':
        await chatFrames[event.type](createChatCommands(daemon, silent), event);
        return;
      case 'chat.resume_request':
        await daemon.resumeChat(event.chatId);
        return;
      case 'chat.pin_request':
        await daemon.lifecycle.setPinned(event.chatId, event.pinned);
        return;
      case 'chat.archive_request':
        await daemon.lifecycle.setArchived(event.chatId, event.archived);
        return;
      case 'chat.delete_request':
        await daemon.lifecycle.setDeleted(event.chatId, event.deleted);
        return;
      case 'chat.rename_request':
        await daemon.lifecycle.setName(event.chatId, event.name);
        return;
      case 'chat.todos_request':
        daemon.todos.set(event.chatId, event.todos);
        return;
      case 'chat.goal_request':
        await daemon.goals.set(event.chatId, event.goals);
        return;
      case 'chat.permission_response':
        daemon.permissions.respond({
          requestId: event.requestId,
          ...(event.chatId !== undefined ? { chatId: event.chatId } : {}),
          decision: event.decision ?? (event.approve ? 'approve' : 'deny'),
          ...(event.editedNewString !== undefined && event.editedNewString !== null
            ? { editedNewString: event.editedNewString }
            : {}),
        });
        return;
      case 'manager.finished_run':
        send(await daemon.specialThread.deliverFinished(event, unwiredPeek));
        return;
      default:
        return;
    }
  } catch (err) {
    let code: ChatErrorCode;
    if (err instanceof FolderNotFoundError) code = 'folder_not_found';
    else if (err instanceof ChatNotFoundError) code = 'chat_not_found';
    else code = 'sdk_error';
    const message = err instanceof Error ? err.message : String(err);
    const chatId = evChatId ?? (event.type === 'chat.spawn_request' ? 'pending-spawn' : 'unknown');
    const seq = daemon.events.allocErrorSeq(chatId);
    send({
      type: 'chat.error',
      chatId,
      error: { code, message },
      seq,
      ...(event.type === 'chat.input' ? { rejectedLocalId: event.localId } : {}),
    });
  }
}

/** Mirror of index.ts handleAttachmentStore. */
function handleAttachmentStore(
  event: Extract<WireEvent, { type: 'patch.attachment.store_request' }>,
  daemon: Daemon,
  send: (e: WireEvent) => void,
): void {
  let bytes: Buffer;
  try {
    bytes = Buffer.from(event.dataBase64, 'base64');
  } catch (err) {
    send({
      type: 'patch.attachment.store_response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'invalid_data', message: `bad base64 data: ${(err as Error).message}` },
    });
    return;
  }
  if (bytes.byteLength === 0) {
    send({
      type: 'patch.attachment.store_response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'invalid_data', message: 'empty attachment' },
    });
    return;
  }
  try {
    const { path } = daemon.attachments.store({
      chatId: event.chatId,
      id: event.id,
      name: event.name,
      mimeType: event.mimeType,
      kind: event.kind,
      bytes,
    });
    send({ type: 'patch.attachment.store_response', requestId: event.requestId, ok: true, path });
  } catch (err) {
    const code = err instanceof AttachmentChatNotFoundError ? 'chat_not_found' : 'internal';
    send({
      type: 'patch.attachment.store_response',
      requestId: event.requestId,
      ok: false,
      error: { code, message: (err as Error).message },
    });
  }
}

/**
 * Voice-note transcribe RPC. The server round-trips the uploaded clip; the
 * host owns Whisper. We stub the transcriber (NEVER call real Whisper) but
 * the FULL server route (multipart upload → round-trip → chat.input injection)
 * is exercised for real.
 */
async function handleVoiceNote(
  event: Extract<WireEvent, { type: 'patch.voice_note.transcribe_request' }>,
  transcribe: (audio: Buffer, format: string) => Promise<string>,
  send: (e: WireEvent) => void,
): Promise<void> {
  let audio: Buffer;
  try {
    audio = Buffer.from(event.audioBase64, 'base64');
  } catch (err) {
    send({
      type: 'patch.voice_note.transcribe_response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'internal', message: `bad base64 audio: ${(err as Error).message}` },
    });
    return;
  }
  try {
    const transcript = await transcribe(audio, event.format);
    send({
      type: 'patch.voice_note.transcribe_response',
      requestId: event.requestId,
      ok: true,
      transcript,
    });
  } catch (err) {
    send({
      type: 'patch.voice_note.transcribe_response',
      requestId: event.requestId,
      ok: false,
      error: { code: 'transcription_failed', message: (err as Error).message },
    });
  }
}

// ------------------------------- assertions --------------------------------

/**
 * THE silent-hang detector. Resolves on the FIRST assistant `chat.message` OR
 * `chat.error` for `chatId`; REJECTS on timeout with a mode-labelled message.
 * A silent hang (no reply and no visible error) therefore FAILS the test — the
 * whole point of this suite.
 */
export function waitReplyOrError(
  client: WireTestClient,
  chatId: string,
  mode: string,
  timeoutMs = 4000,
): Promise<{ kind: 'reply'; event: ChatMessageEvent } | { kind: 'error'; event: ChatErrorEvent }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubM();
      unsubE();
      reject(
        new Error(
          `[${mode}] SILENT HANG: no reply and no visible error for chat ${chatId} within ${timeoutMs}ms`,
        ),
      );
    }, timeoutMs);
    const unsubM = client.on('chat.message', (e) => {
      if (e.chatId !== chatId || e.role !== 'assistant') return;
      clearTimeout(timer);
      unsubM();
      unsubE();
      resolve({ kind: 'reply', event: e });
    });
    const unsubE = client.on('chat.error', (e) => {
      if (e.chatId !== chatId) return;
      clearTimeout(timer);
      unsubM();
      unsubE();
      resolve({ kind: 'error', event: e });
    });
  });
}

/**
 * Record every event of the given `types` into a growing array (WireTestClient
 * has no built-in buffer, so a `waitFor` registered late can miss a fanned-out
 * event). Register this BEFORE the action that triggers the events.
 */
export function record(client: WireTestClient, types: WireEvent['type'][]): WireEvent[] {
  const arr: WireEvent[] = [];
  for (const t of types) {
    client.on(t as never, ((e: WireEvent) => arr.push(e)) as never);
  }
  return arr;
}

/** Assert a REPLY (not an error) arrives within the timeout; return it. */
export async function expectReply(
  client: WireTestClient,
  chatId: string,
  mode: string,
  timeoutMs = 4000,
): Promise<ChatMessageEvent> {
  const outcome = await waitReplyOrError(client, chatId, mode, timeoutMs);
  if (outcome.kind === 'error') {
    throw new Error(
      `[${mode}] expected a reply but got a chat.error: ${outcome.event.error.code} — ${outcome.event.error.message}`,
    );
  }
  return outcome.event;
}
