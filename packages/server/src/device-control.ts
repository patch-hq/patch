// Voice devices connect to the server (spec/16 § Connection model). A device
// holds only the server's address and its own credential, so it works on any
// network and needs no host's LAN address. On a wake the server mints the voice
// session itself and records which host owns the target chat, so the device's
// audio WSS (`/audio/:sessionId`, audio-relay.ts) reaches that host: the
// device never knows or cares where the agent runs.
//
// NO FALLBACKS: a bad credential, a revoked device, a hello for a different
// device or a chat no host owns is refused loudly.

import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import WebSocket from 'ws';
import {
  AuthError,
  CredentialExpiredError,
  isDeviceSurfaceKind,
  mintSurfaceCredential,
  verifySurfaceCredential,
  type DeviceSurfaceKind,
} from '@patch/auth';
import { ulid } from 'ulid';
import { z } from 'zod';
import {
  AUTH_CLOSE_REASONS,
  DEVICE_ANSWER_TO,
  SPECIAL_THREAD_IDS,
  type DeviceFrame,
} from '@patch/wire';
import {
  decodeDeviceControl,
  encodeDeviceControl,
  type DeviceControlOutbound,
} from '@patch/wire/device-control';
import { proofOf, requestUnproved } from './caller/device-proof.js';
import type { Registry } from './registry.js';
import type { RecordSession } from './audio-relay.js';
import type { ChatState } from './chat-state.js';
import type { MintVoice } from './voice/token.js';
import { DIAG_CLIP_MAX_BYTES, DeviceDiag, DiagError } from './device-diag.js';
import type { Timer } from '@patch/wire';
import type { ScreenService } from './screens.js';
import type { TvService } from './tv.js';
import { authed } from './http/authed.js';
import { createAsks, type AskPeers } from './peer-asks.js';
import {
  allowFrames,
  CLOSE_PRE_SIGN_IN_OVERFLOW,
  PRE_SIGN_IN_FRAMES,
  signedIn,
} from './edge/index.js';

/** A TV is a screen too: it is shown the same pages, cards and timers. */
const isScreenKind = (kind: DeviceSurfaceKind): boolean => kind === 'screen' || kind === 'tv';

export const DEVICE_CONTROL_PATH = '/device/control';

/** The WebSocket subprotocol a browser device offers first, with its token second. */
export const DEVICE_SUBPROTOCOL = 'patch.device';

/** How long a device stays open for a follow-up after a reply, unless Patch says otherwise. */
export const DEFAULT_FOLLOWUP_MS = 5000;

const DiagBody = z
  .object({
    command: z.string().trim().min(1).max(255),
    /** A clip for the command (`inject`): base64 PCM16 16 kHz mono, 15 s at most. */
    audio: z.string().min(1).optional(),
  })
  .strict();

const AddDeviceBody = z
  .object({
    label: z.string().trim().min(1).max(60),
    kind: z.enum(['voice-device', 'screen', 'tv']),
  })
  .strict();

/** WebSocket close code for a refused credential (application range). */
const CLOSE_UNAUTHORISED = 4401;

/** The server will not take this device's token: final, unlike a fault while checking it. */
class DeviceRefused extends Error {}

/** The device has proved its key before, and did not on this connection. */
class DeviceUnproved extends Error {
  constructor() {
    super('This device has not shown its key. Check its clock, or add it again in Patch settings.');
  }
}

/** Closes a connection whose device has connected again elsewhere: the newest connection wins. */
export const CLOSE_REPLACED = 4409;

/** Ping a device this often; a device silent for the timeout is dropped so it reconnects. */
const DEVICE_PING_INTERVAL_MS = 10_000;
const DEVICE_SILENCE_TIMEOUT_MS = 30_000;

/**
 * The server's asks of devices (`peer-asks.ts`). Built once, before the socket route, because the TV service
 * asks through it and the route needs the TV service: `send` is the route's `sendTo`, reached lazily. The
 * route feeds it each frame a device sends (`frame`) and each device that left (`gone`).
 */
export function createDeviceAsks(deps: {
  send: (deviceId: string, frame: DeviceFrame) => boolean;
  idGenerator: () => string;
  logger: Pick<Logger, 'warn'>;
}) {
  let onFrame: Parameters<AskPeers<DeviceFrame>['onFrame']>[0] = () => false;
  let onGone: (deviceId: string) => void = () => undefined;
  const peers: AskPeers<DeviceFrame> = {
    route: (_surfaceId, frame, deviceId) =>
      deviceId !== undefined && deps.send(deviceId, frame) ? deviceId : null,
    onFrame: (handler) => void (onFrame = handler),
    onGone: (handler) => void (onGone = handler),
  };
  const asks = createAsks<DeviceFrame & { requestId?: string }, typeof DEVICE_ANSWER_TO>(
    peers,
    DEVICE_ANSWER_TO,
    {
      ...deps,
      away: () => ({ error: 'device_offline', message: 'The device is offline' }),
    },
  );
  return {
    asks,
    /** A frame arrived from `deviceId`; true when it answered an ask. */
    frame: (frame: DeviceFrame, deviceId: string): boolean => onFrame(frame, deviceId),
    /** `deviceId`'s socket closed or was replaced: nothing it was asked will be answered. */
    gone: (deviceId: string): void => onGone(deviceId),
  };
}

export type DeviceAsks = ReturnType<typeof createDeviceAsks>;

export interface DeviceControlDeps {
  logger: Logger;
  /** Hears every answer a device gives and every device that leaves. */
  asks: Pick<DeviceAsks, 'asks' | 'frame' | 'gone'>;
  registry: Registry;
  chatState: Pick<ChatState, 'open'>;
  mintVoice: MintVoice;
  isHostOnline: (hostId: string) => boolean;
  recordSession: RecordSession;
  /** The chat a wake-word conversation goes to. Defaults to the Manager. */
  targetChatId?: () => string;
  /** The follow-up window sent with each session. */
  followupMs?: () => number;
  /** Text the session's host should speak as soon as the device joins (announcements). */
  queueSpeech?: (sessionId: string, text: string) => void;
  nowMs?: () => number;
  /**
   * Liveness probing of device sockets. A connection that dies without closing
   * (a proxy or the server restarting under it) would otherwise stay listed as
   * online while no wake ever arrives; with no pong or frame inside the timeout
   * the socket is terminated, so the device sees the drop and reconnects.
   */
  keepalive?: { pingIntervalMs: number; silenceTimeoutMs: number };
  /** Timers and alarms (spec/16 § Timers and alarms): read on connect, told when one is stopped. */
  timers?: { list: () => Timer[]; stop: (timerId: string) => boolean };
  /** What each screen shows (spec/16 § Screens): sent to a screen on connect and after each change. */
  screens?: ScreenService;
  /** The TV's bedtime, PIN and commands (spec/16 § TV). */
  tv?: TvService;
  /** Test seam: credential verifier. */
  verifyCredential?: typeof verifySurfaceCredential;
}

export interface DevicePresence {
  deviceId: string;
  label: string;
  kind: DeviceSurfaceKind;
  muted: boolean;
  fwVersion: string;
  connectedAt: number;
  /** When the user last spoke to it (a wake), or 0. */
  lastUsedAt: number;
}

/** A spoken announcement for the house (`patch_speak`, spec/09 § speakers). */
export interface Announcement {
  /** The chat that is speaking; its host speaks the text. */
  chatId: string;
  message: string;
  /** A device id or name to speak on; otherwise the one used most recently, else every device. */
  deviceId?: string;
}

interface Socket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  ping(): void;
  terminate(): void;
  on(event: 'pong', handler: () => void): void;
  on(event: 'message', handler: (data: Buffer) => void): void;
  on(event: 'close', handler: () => void): void;
  on(event: 'error', handler: (err: Error) => void): void;
}

export interface DeviceControlHandle {
  /** Devices connected right now. */
  list(): DevicePresence[];
  /** Speak an announcement on the right device(s). Returns how many it went to (0: none reachable). */
  announce(a: Announcement): Promise<number>;
  /** Tell every connected device the timers as they now stand. */
  syncTimers(timers: Timer[]): void;
  /** Tell a screen what it now shows. */
  syncScreen(screenId: string): void;
  /** Tell every connected screen what it now shows (the glance cards changed). */
  syncScreens(): void;
  /** Send a frame to one connected device; false when it is not connected. */
  sendTo(deviceId: string, frame: DeviceControlOutbound): boolean;
  /** Close a device's connection: its token is revoked, unless `reason` says it may connect again. */
  disconnect(deviceId: string, reason?: string): void;
  /**
   * Ask every connected voice device to check for new firmware now (the diag
   * `update-check`). Resolves with how many took it; each that did not is logged.
   */
  checkFirmware(): Promise<number>;
}

interface Live {
  socket: Socket;
  presence: DevicePresence;
  accountId: string;
  /** The timers it was last told of, which are the ones it may stop. */
  toldTimers: ReadonlySet<string>;
}

export function registerDeviceControlRoute(
  app: FastifyInstance,
  deps: DeviceControlDeps,
): DeviceControlHandle {
  const now = deps.nowMs ?? Date.now;
  const verify = deps.verifyCredential ?? verifySurfaceCredential;
  const target = deps.targetChatId ?? ((): string => SPECIAL_THREAD_IDS.manager);
  const live = new Map<string, Live>();

  const send = (socket: Socket, frame: DeviceControlOutbound): void => {
    if (socket.readyState === WebSocket.OPEN) socket.send(encodeDeviceControl(frame));
  };

  /**
   * What one device is told about the timers. Everything running (the ring
   * counts down the one the device set; others are there to show). A ringing
   * timer sounds on the device that set it, or on every device when the setter
   * is not connected, so an alarm is never lost to an unplugged speaker. A
   * screen only shows: it gets every timer, and a ringing one rings on every screen.
   */
  const tellTimers = (deviceId: string, device: Live, timers: Timer[]): void => {
    const told = timers.filter(
      (t) =>
        isScreenKind(device.presence.kind) ||
        t.state !== 'ringing' ||
        t.deviceId === deviceId ||
        t.deviceId === undefined ||
        !live.has(t.deviceId),
    );
    device.toldTimers = new Set(told.map((t) => t.id));
    send(device.socket, {
      type: 'timers',
      serverNow: now(),
      timers: told.map((t) => ({
        id: t.id,
        label: t.label,
        kind: t.kind,
        endsAt: t.endsAt,
        totalMs: t.totalMs,
        state: t.state,
        ...(t.leftMs !== undefined ? { leftMs: t.leftMs } : {}),
        own: t.deviceId === deviceId,
      })),
    });
  };

  const syncTimers = (timers: Timer[]): void => {
    for (const [deviceId, device] of live) tellTimers(deviceId, device, timers);
  };

  const syncScreen = (screenId: string): void => {
    const e = live.get(screenId);
    if (e && deps.screens) send(e.socket, { type: 'screen', ...deps.screens.state(screenId) });
  };

  const syncScreens = (): void => {
    for (const [id, e] of live) if (isScreenKind(e.presence.kind)) syncScreen(id);
  };

  /**
   * A device presents its token, and the proof of its key when it has one, as
   * headers (firmware, the TV app) or, from a browser that cannot set any, as
   * the WebSocket subprotocols after `patch.device`.
   */
  const shownBy = (req: FastifyRequest): { token: string; proof: string | undefined } => {
    const auth = req.headers.authorization;
    if (auth?.startsWith('Bearer ')) {
      return { token: auth.slice('Bearer '.length).trim(), proof: proofOf(req) };
    }
    const offered = req.headers['sec-websocket-protocol'] ?? '';
    const [name, token, proof] = offered.split(',').map((s) => s.trim());
    if (name === DEVICE_SUBPROTOCOL && token) return { token, proof };
    throw new DeviceRefused('missing bearer');
  };

  const authenticate = async ({
    token,
    proof,
  }: ReturnType<typeof shownBy>): Promise<{
    deviceId: string;
    label: string;
    accountId: string;
    kind: DeviceSurfaceKind;
    /** Unix seconds; never, for a credential with no `exp`. */
    expiresAt: number;
  }> => {
    const account = deps.registry.getAccount();
    if (!account) throw new DeviceRefused('no account');
    const nowSec = Math.floor(now() / 1000);
    const signed = await verify(token, {
      userPublicKey: account.userPublicKey,
      // One not bound to a device key carries no exp; removing the device ends it.
      expectAnyExp: true,
      now: nowSec,
    });
    const kind = deps.registry.surfaceKindOf(signed);
    if (!isDeviceSurfaceKind(kind)) throw new DeviceRefused(`${kind} is not a device`);
    const claims = { ...signed, surface_kind: kind };
    if (deps.registry.surfaceCredentialRefusal(claims)) throw new DeviceRefused('device revoked');
    if (requestUnproved(deps.registry, claims, token, proof, nowSec)) throw new DeviceUnproved();
    return {
      deviceId: claims.surface_id,
      label: claims.label,
      accountId: account.accountId,
      kind,
      expiresAt: claims.exp ?? Infinity,
    };
  };

  const openSession = async (
    socket: Socket,
    deviceId: string,
    accountId: string,
    opts: { chatId: string; conversational: boolean; speak?: string },
  ): Promise<boolean> => {
    const { chatId } = opts;
    const chat = await deps.chatState.open(chatId);
    if (!chat || !deps.isHostOnline(chat.hostId)) {
      deps.logger.warn({ deviceId, chatId }, 'device-control: no online host owns the target chat');
      if (opts.conversational)
        send(socket, { type: 'error', message: `${chatId} is not reachable right now` });
      return false;
    }
    const sessionId = randomBytes(12).toString('hex');
    const { token } = await deps.mintVoice({
      accountId,
      surfaceId: deviceId,
      sessionId,
      chatId,
      nowMs: now(),
    });
    deps.recordSession(sessionId, { hostId: chat.hostId, surfaceId: deviceId });
    if (opts.speak !== undefined) deps.queueSpeech?.(sessionId, opts.speak);
    send(socket, {
      type: 'session_start',
      sessionId,
      voiceToken: token,
      accountId,
      chatId,
      conversational: opts.conversational,
      followupMs: (deps.followupMs ?? ((): number => DEFAULT_FOLLOWUP_MS))(),
    });
    deps.logger.info(
      { deviceId, sessionId, chatId, hostId: chat.hostId, announcement: opts.speak !== undefined },
      'device-control: session opened',
    );
    return true;
  };

  const voiceSocket = (deviceId: string): Socket | undefined => {
    const e = live.get(deviceId);
    return e && e.presence.kind === 'voice-device' && e.socket.readyState === WebSocket.OPEN
      ? e.socket
      : undefined;
  };
  const diag = new DeviceDiag({
    asks: deps.asks.asks,
    connected: (deviceId) => voiceSocket(deviceId) !== undefined,
    send: (deviceId, frame) => {
      const socket = voiceSocket(deviceId);
      if (!socket) return false;
      send(socket, frame);
      return true;
    },
  });

  app.get(DEVICE_CONTROL_PATH, { websocket: true }, (socket: Socket, req) => {
    // Frames that arrive while the credential is being checked are held, so
    // the device's hello (sent the instant the socket opens) isn't lost.
    const held: Buffer[] = [];
    let ready: ((data: Buffer) => void) | null = null;
    let lastAlive = now();
    let expiresAt = Infinity;
    const { pingIntervalMs, silenceTimeoutMs } = deps.keepalive ?? {
      pingIntervalMs: DEVICE_PING_INTERVAL_MS,
      silenceTimeoutMs: DEVICE_SILENCE_TIMEOUT_MS,
    };
    const keepalive = setInterval(() => {
      if (now() - lastAlive > silenceTimeoutMs) {
        deps.logger.warn(
          { silentMs: now() - lastAlive },
          'device-control: device silent; dropping',
        );
        socket.terminate();
        return;
      }
      if (now() >= expiresAt * 1000) {
        socket.close(CLOSE_UNAUTHORISED, AUTH_CLOSE_REASONS.expired);
        return;
      }
      socket.ping();
    }, pingIntervalMs);
    keepalive.unref();
    socket.on('pong', () => {
      lastAlive = now();
    });
    socket.on('close', () => clearInterval(keepalive));
    socket.on('message', (data: Buffer) => {
      lastAlive = now();
      if (ready) ready(data);
      else if (held.length < PRE_SIGN_IN_FRAMES) held.push(data);
      else {
        socket.close(
          CLOSE_PRE_SIGN_IN_OVERFLOW,
          `more than ${PRE_SIGN_IN_FRAMES} frames before sign-in`,
        );
      }
    });
    void Promise.resolve()
      .then(() => authenticate(shownBy(req)))
      .then(
        ({ deviceId, label, accountId, kind, expiresAt: until }) => {
          expiresAt = until;
          allowFrames(socket, 'device');
          signedIn(req.peer);
          let helloed = false;
          const handle = (data: Buffer): void => {
            let frame;
            try {
              frame = decodeDeviceControl(data);
            } catch {
              send(socket, { type: 'error', message: 'malformed control frame' });
              return;
            }
            switch (frame.type) {
              case 'hello': {
                if (frame.deviceId !== deviceId) {
                  deps.logger.warn(
                    { deviceId, hello: frame.deviceId },
                    'device-control: hello for another device',
                  );
                  socket.close(CLOSE_UNAUTHORISED, 'hello deviceId mismatch');
                  return;
                }
                helloed = true;
                const unsaved = deps.registry.touchSurface(deviceId);
                if (unsaved) {
                  deps.logger.error(
                    { deviceId, err: unsaved.message },
                    'device-control: could not save when this device was last used',
                  );
                }
                const previous = live.get(deviceId);
                if (previous && previous.socket !== socket) {
                  // Before the close, which this socket's own handler would skip: it no longer owns the entry.
                  deps.asks.gone(deviceId);
                  previous.socket.close(CLOSE_REPLACED, 'replaced');
                }
                const device: Live = {
                  socket,
                  accountId,
                  toldTimers: new Set(),
                  presence: {
                    deviceId,
                    label,
                    kind,
                    muted: frame.muted,
                    fwVersion: frame.fwVersion,
                    connectedAt: now(),
                    lastUsedAt: previous?.presence.lastUsedAt ?? 0,
                  },
                };
                live.set(deviceId, device);
                deps.logger.info(
                  { deviceId, fwVersion: frame.fwVersion },
                  'device-control: device online',
                );
                if (deps.timers) tellTimers(deviceId, device, deps.timers.list());
                if (isScreenKind(kind)) syncScreen(deviceId);
                if (kind === 'tv' && deps.tv) {
                  try {
                    send(socket, deps.tv.configFrame());
                  } catch (err) {
                    // Say so on the TV rather than leave it with no bedtime.
                    send(socket, {
                      type: 'error',
                      message: err instanceof Error ? err.message : String(err),
                    });
                  }
                }
                return;
              }
              case 'mute_changed': {
                const entry = live.get(deviceId);
                if (entry) entry.presence.muted = frame.muted;
                return;
              }
              case 'wake_detected': {
                if (isScreenKind(kind)) {
                  send(socket, { type: 'error', message: 'a screen has no wake word' });
                  return;
                }
                if (!helloed) {
                  send(socket, { type: 'error', message: 'wake_detected before hello' });
                  return;
                }
                const entry = live.get(deviceId);
                if (entry) entry.presence.lastUsedAt = now();
                void openSession(socket, deviceId, accountId, {
                  chatId: target(),
                  conversational: true,
                }).catch((err: unknown) =>
                  deps.logger.error({ deviceId, err }, 'device-control: session not opened'),
                );
                return;
              }
              case 'session_end':
                deps.logger.info(
                  { deviceId, reason: frame.reason },
                  'device-control: session ended',
                );
                return;
              case 'timer_stopped':
                if (
                  !live.get(deviceId)?.toldTimers.has(frame.timerId) ||
                  !deps.timers?.stop(frame.timerId)
                ) {
                  send(socket, { type: 'error', message: `no timer ${frame.timerId}` });
                }
                return;
              case 'screen_dismissed':
                if (!isScreenKind(kind) || !deps.screens?.dismiss(deviceId, frame.pageId)) {
                  send(socket, { type: 'error', message: `no page ${frame.pageId}` });
                }
                return;
              case 'screen_state':
                if (
                  !isScreenKind(kind) ||
                  !deps.screens?.saveState(deviceId, frame.pageId, frame.state)
                ) {
                  send(socket, { type: 'error', message: `no page ${frame.pageId}` });
                }
                return;
              case 'card_dismissed':
                if (!isScreenKind(kind) || !deps.screens?.dismissCard(frame.cardId)) {
                  send(socket, { type: 'error', message: `no card ${frame.cardId}` });
                }
                return;
              case 'diag_result':
                if (!deps.asks.frame(frame, deviceId)) {
                  send(socket, { type: 'error', message: `no diag request ${frame.requestId}` });
                }
                return;
              case 'tv_result':
                if (!deps.asks.frame(frame, deviceId)) {
                  send(socket, { type: 'error', message: `no TV request ${frame.requestId}` });
                }
                return;
              case 'tv_unlocked':
                if (kind !== 'tv' || !deps.tv) {
                  send(socket, { type: 'error', message: 'only a TV is locked' });
                  return;
                }
                deps.tv.unlocked(frame.night);
                return;
              case 'ring_accepted':
              case 'ring_dismissed':
                // Rings are not routed through the server yet; nothing to accept.
                return;
            }
          };
          ready = handle;
          for (const data of held.splice(0)) handle(data);
          socket.on('close', () => {
            const entry = live.get(deviceId);
            if (entry && entry.socket === socket) {
              live.delete(deviceId);
              deps.asks.gone(deviceId);
              deps.logger.info({ deviceId }, 'device-control: device offline');
            }
          });
        },
        (err: Error) => {
          // A token refused is final for the device. One that ran out is renewed, and
          // any other failure dialled again (spec/10 § Renewal, the same 4401 reasons
          // as the account socket): a device without its proof may have its clock set
          // yet, or its page replaced.
          const expired = err instanceof CredentialExpiredError;
          const refused = !expired && (err instanceof DeviceRefused || err instanceof AuthError);
          deps.logger.warn({ err: err.message, refused }, 'device-control: refused');
          if (err instanceof DeviceUnproved) send(socket, { type: 'error', message: err.message });
          const again = expired ? AUTH_CLOSE_REASONS.expired : AUTH_CLOSE_REASONS.error;
          socket.close(CLOSE_UNAUTHORISED, refused ? 'unauthorised' : again);
        },
      );
    socket.on('error', () => undefined);
  });

  // Removing a device disconnects it at once; this catches a revocation made any other way.
  const sweep = setInterval(() => {
    for (const [deviceId, entry] of live) {
      if (deps.registry.isSurfaceRevoked(deviceId))
        entry.socket.close(CLOSE_UNAUTHORISED, 'revoked');
    }
  }, 60_000);
  sweep.unref();
  app.addHook('onClose', async () => clearInterval(sweep));

  // Settings → Voice devices → Add device: a long-lived token the device is set
  // up with. It is shown once; revoking it (POST /api/auth/revoke) cuts the
  // device off, including a connection that is already open.
  app.post(
    '/api/devices',
    authed(deps.registry, async (req, reply) => {
      const parsed = AddDeviceBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'invalid_input',
          message: 'label is required (1-60 characters), and kind is voice-device, screen or tv',
        });
      }
      const { kind: surfaceKind, label } = parsed.data;
      const surfaceId = ulid();
      const token = await deps.registry.signFor(
        (userPrivateKey) =>
          mintSurfaceCredential({ userPrivateKey, surfaceId, surfaceKind, label }),
        () =>
          deps.registry.upsertSurface({
            surfaceId,
            surfaceKind,
            label,
            issuedAt: Math.floor(now() / 1000),
          }),
      );
      deps.logger.info({ surfaceId, kind: parsed.data.kind }, 'device-control: device added');
      // Where the device reaches this server from outside, when the server is told its public address.
      const serverUrl = (process.env['PATCH_PUBLIC_URL'] ?? process.env['PATCH_SERVER_URL'] ?? '')
        .trim()
        .replace(/\/+$/, '');
      return reply
        .code(200)
        .send({ surfaceId, label: parsed.data.label, token, serverUrl: serverUrl || null });
    }),
  );

  // spec/16 § Diagnostics: run one console command on a connected voice device.
  app.post(
    '/api/devices/:id/diag',
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply) => {
      const parsed = DiagBody.safeParse(req.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'invalid_input', message: 'command is required (1-255 characters)' });
      }
      const deviceId = req.params.id;
      deps.logger.info({ deviceId, command: parsed.data.command }, 'device-control: diag');
      try {
        const clip =
          parsed.data.audio === undefined ? undefined : Buffer.from(parsed.data.audio, 'base64');
        if (
          clip !== undefined &&
          (clip.length === 0 || clip.length % 2 !== 0 || clip.length > DIAG_CLIP_MAX_BYTES)
        ) {
          return reply.code(400).send({
            error: 'invalid_input',
            message: 'audio is base64 PCM16 16 kHz mono, 15 seconds at most',
          });
        }
        const answer = await diag.run(deviceId, parsed.data.command, clip);
        return reply.code(answer.ok ? 200 : 422).send({
          ok: answer.ok,
          output: answer.output,
          ...(answer.audio
            ? {
                audio: {
                  format: 'pcm_s16le',
                  sampleRate: 16000,
                  base64: answer.audio.toString('base64'),
                },
              }
            : {}),
        });
      } catch (err) {
        if (err instanceof DiagError) {
          const status = { device_offline: 409, device_timeout: 504, device_answer_too_large: 502 };
          return reply.code(status[err.code]).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    }),
  );

  const announce = async (a: Announcement): Promise<number> => {
    const reachable = [...live.values()].filter(
      (e) => e.presence.kind === 'voice-device' && !e.presence.muted,
    );
    let chosen: typeof reachable;
    if (a.deviceId !== undefined) {
      const want = a.deviceId.toLowerCase();
      chosen = reachable.filter(
        (e) => e.presence.deviceId === a.deviceId || e.presence.label.toLowerCase() === want,
      );
    } else {
      const recent = reachable.filter((e) => e.presence.lastUsedAt > 0);
      recent.sort((x, y) => y.presence.lastUsedAt - x.presence.lastUsedAt);
      chosen = recent.length > 0 ? recent.slice(0, 1) : reachable;
    }
    let spoken = 0;
    for (const e of chosen) {
      const ok = await openSession(e.socket, e.presence.deviceId, e.accountId, {
        chatId: a.chatId,
        conversational: false,
        speak: a.message,
      });
      if (ok) spoken++;
    }
    return spoken;
  };

  return {
    list: () => [...live.values()].map((e) => ({ ...e.presence })),
    announce,
    syncTimers,
    syncScreen,
    syncScreens,
    sendTo: (deviceId, frame) => {
      const e = live.get(deviceId);
      if (!e || e.socket.readyState !== WebSocket.OPEN) return false;
      send(e.socket, frame);
      return true;
    },
    disconnect: (deviceId, reason = 'revoked'): void => {
      live.get(deviceId)?.socket.close(CLOSE_UNAUTHORISED, reason);
    },
    checkFirmware: async (): Promise<number> => {
      const ids = [...live.values()]
        .filter((e) => e.presence.kind === 'voice-device')
        .map((e) => e.presence.deviceId);
      const results = await Promise.all(
        ids.map(async (deviceId) => {
          try {
            const a = await diag.run(deviceId, 'update-check');
            if (!a.ok) throw new Error(a.output || 'the device refused update-check');
            return true;
          } catch (err) {
            deps.logger.error(
              { deviceId, err: err instanceof Error ? err.message : String(err) },
              'device-control: update-check not taken',
            );
            return false;
          }
        }),
      );
      return results.filter(Boolean).length;
    },
  };
}
