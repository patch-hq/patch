// A direct call's Deepgram Flux stream (spec/07 § Direct calls). The device has no
// key, so the chat's host holds the WebSocket to Flux open for it: the device's
// microphone arrives here as ordered `patch.voice.direct_flux_audio` frames, goes
// to Deepgram, and Flux's turn events go back as `direct_flux_event` frames. Flux's
// own end-of-turn event ends the user's turn; nothing here decides one. A failure
// is answered with its reason and never by another engine.

import { readKey, type KeySource } from './keySource.js';
import type { Logger } from 'pino';
import WebSocket from 'ws';
import type {
  PatchVoiceDirectFluxAudioEvent,
  PatchVoiceDirectFluxCloseEvent,
  PatchVoiceDirectFluxOpenEvent,
  WireEvent,
} from '@patch/wire';
import type { FluxEvent } from '@patch/wire/flux';
import { ProviderLimitError } from './providerLimits.js';
import { ProviderRefusal, refusalFrom } from './providerRefusal.js';
import { directSttUsd } from './voiceCost.js';

const FLUX_URL = 'wss://api.deepgram.com/v2/listen';
const SAMPLE_RATE = 16_000;
/** The host says it is still there this often, so the server can tell a silent stream from a dead host. */
const PING_MS = 5000;
const CONNECT_TIMEOUT_MS = 10_000;

export interface DirectFluxDeps {
  /** The account's Deepgram key on this host, read per stream. */
  key: () => KeySource;
  callOn?: (chatId: string) => string | undefined;
  /** The WebSocket to Flux (tests). */
  connect?: (url: string, headers: Record<string, string>) => FluxSocket;
  pingMs?: number;
  logger: Pick<Logger, 'warn' | 'info'>;
}

/** The part of a WebSocket the stream uses. */
export interface FluxSocket {
  on(event: 'open', f: () => void): unknown;
  on(event: 'message', f: (data: WebSocket.RawData, isBinary: boolean) => void): unknown;
  on(event: 'close', f: (code: number, reason: Buffer) => void): unknown;
  on(event: 'error', f: (e: Error) => void): unknown;
  on(event: 'unexpected-response', f: (req: unknown, res: UnexpectedResponse) => void): unknown;
  send(data: string | Uint8Array): void;
  close(): void;
  terminate(): void;
}
interface UnexpectedResponse {
  statusCode?: number;
  headers: Record<string, string | string[] | undefined>;
  on(event: 'data', f: (c: Buffer) => void): unknown;
  on(event: 'end', f: () => void): unknown;
}

interface Session {
  requestId: string;
  chatId: string;
  model: string;
  socket: FluxSocket;
  open: boolean;
  nextSeq: number;
  /** Audio that arrived before Deepgram answered. */
  held: Buffer[];
  samples: number;
  over: boolean;
  closedByDevice: boolean;
  ping: NodeJS.Timeout;
  connectTimer: NodeJS.Timeout;
}

const sessions = new Map<string, Session>();
/** Streams whose key is still being asked for, with the audio already sent to them. */
const opening = new Map<string, PatchVoiceDirectFluxAudioEvent[]>();

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? n : undefined;
};

const KIND: Record<string, Extract<FluxEvent, { turnIndex: number }>['kind']> = {
  StartOfTurn: 'start',
  Update: 'update',
  EagerEndOfTurn: 'eager',
  TurnResumed: 'resumed',
  EndOfTurn: 'end',
};

/** Flux's `TurnInfo` as the device is told it; null for anything else. */
export function fluxTurnEvent(
  m: Record<string, unknown>,
  costUsd: (event: 'end') => number | null,
): FluxEvent | null {
  if (m.type !== 'TurnInfo' || typeof m.event !== 'string') return null;
  const kind = KIND[m.event];
  if (!kind) return null;
  const words = Array.isArray(m.words) ? (m.words as { end?: unknown }[]) : [];
  const lastWordEnd = words.length > 0 ? num(words[words.length - 1]!.end) : undefined;
  const firstWordStart =
    words.length > 0 ? num((words[0] as { start?: unknown }).start) : undefined;
  const confidence = num(m.end_of_turn_confidence);
  return {
    kind,
    turnIndex: Math.max(0, Math.trunc(num(m.turn_index) ?? 0)),
    transcript: typeof m.transcript === 'string' ? m.transcript : '',
    windowEnd: Math.max(0, num(m.audio_window_end) ?? 0),
    ...(firstWordStart !== undefined ? { firstWordStart: Math.max(0, firstWordStart) } : {}),
    ...(lastWordEnd !== undefined ? { lastWordEnd: Math.max(0, lastWordEnd) } : {}),
    ...(confidence !== undefined ? { confidence } : {}),
    ...(kind === 'end' && typeof m.trigger === 'string' ? { trigger: m.trigger } : {}),
    ...(kind === 'end' ? { costUsd: costUsd('end') } : {}),
  };
}

/** A Deepgram `Error` code that trying again cannot fix: the key, the account, the request itself. */
const FINAL_CODES = /AUTH|FORBIDDEN|PAYMENT|CREDIT|BALANCE|INVALID|BAD_REQUEST|UNSUPPORTED/i;

export async function handleFluxOpen(
  event: PatchVoiceDirectFluxOpenEvent,
  deps: DirectFluxDeps,
  sender: (e: WireEvent) => void,
): Promise<void> {
  const { requestId, chatId, model } = event;
  const sendEvent = (e: FluxEvent): void =>
    sender({ type: 'patch.voice.direct_flux_event', requestId, event: e });
  opening.set(requestId, []);
  let key: string | undefined;
  try {
    key = await readKey(deps.key());
  } catch (err) {
    opening.delete(requestId);
    sender({
      type: 'patch.voice.direct_flux_closed',
      requestId,
      ok: false,
      retryable: true,
      error: { code: 'internal', message: (err as Error).message },
    });
    return;
  }
  const early = opening.get(requestId);
  // Closed by the device while the key was on its way.
  if (!early) return;
  opening.delete(requestId);
  if (key === undefined) {
    sender({
      type: 'patch.voice.direct_flux_closed',
      requestId,
      ok: false,
      retryable: false,
      error: {
        code: 'key_missing',
        message: 'The account has no Deepgram key. Add it in Settings → Connected services.',
      },
    });
    return;
  }
  const params = new URLSearchParams({
    model,
    encoding: 'linear16',
    sample_rate: String(SAMPLE_RATE),
    eot_threshold: String(event.eotThreshold),
    eot_timeout_ms: String(event.eotTimeoutMs),
  });
  if (event.eagerEotThreshold !== undefined) {
    params.set('eager_eot_threshold', String(event.eagerEotThreshold));
  }
  const headers = { Authorization: `Token ${key}` };
  const url = `${FLUX_URL}?${params}`;
  const socket = deps.connect
    ? deps.connect(url, headers)
    : (new WebSocket(url, { headers }) as unknown as FluxSocket);
  const s: Session = {
    requestId,
    chatId,
    model,
    socket,
    open: false,
    nextSeq: 0,
    held: [],
    samples: 0,
    over: false,
    closedByDevice: false,
    ping: setInterval(() => sendEvent({ kind: 'ping' }), deps.pingMs ?? PING_MS),
    connectTimer: setTimeout(
      () => finish({ message: 'could not connect to Deepgram', retryable: true }),
      CONNECT_TIMEOUT_MS,
    ),
  };
  sessions.set(requestId, s);
  for (const frame of early) handleFluxAudio(frame, deps, sender);
  const audioSeconds = (): number => s.samples / SAMPLE_RATE;
  const cost = (): number | null => directSttUsd('deepgram-flux', model, audioSeconds());

  function finish(why?: { message: string; retryable: boolean; code?: 'engine_failed' }): void {
    if (s.over) return;
    s.over = true;
    clearInterval(s.ping);
    clearTimeout(s.connectTimer);
    sessions.delete(requestId);
    try {
      socket.terminate();
    } catch {
      // already closed
    }
    sender({
      type: 'patch.voice.direct_flux_closed',
      requestId,
      ok: why === undefined,
      audioSeconds: Number(audioSeconds().toFixed(2)),
      costUsd: cost(),
      ...(why
        ? {
            retryable: why.retryable,
            error: { code: why.code ?? 'engine_failed', message: why.message },
          }
        : {}),
    });
    if (why) {
      deps.logger.warn(
        { chatId, callId: deps.callOn?.(chatId), model, ...why },
        'direct call: flux stream failed',
      );
    }
  }

  socket.on('open', () => {
    clearTimeout(s.connectTimer);
    s.open = true;
    for (const b of s.held) socket.send(b);
    s.held = [];
  });
  socket.on('message', (data, isBinary) => {
    if (isBinary) return;
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(data.toString()) as Record<string, unknown>;
    } catch {
      return;
    }
    if (m.type === 'Connected') {
      deps.logger.info({ chatId, callId: deps.callOn?.(chatId), model }, 'direct call: flux ready');
      sendEvent({ kind: 'ready' });
      return;
    }
    const turn = fluxTurnEvent(m, cost);
    if (turn) {
      sendEvent(turn);
      return;
    }
    if (m.type === 'Error') {
      const code = typeof m.code === 'string' ? m.code : 'ERROR';
      const description = typeof m.description === 'string' ? m.description : code;
      finish({ message: description, retryable: !FINAL_CODES.test(code) });
      return;
    }
    if (m.type === 'Warning') {
      deps.logger.warn(
        { chatId, model, said: m.description, code: m.code },
        'direct call: flux warning',
      );
    }
  });
  socket.on('unexpected-response', (_req, res) => {
    const chunks: Buffer[] = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      const status = res.statusCode ?? 0;
      const refusal = refusalFrom(
        'Deepgram',
        status,
        Buffer.concat(chunks).toString(),
        typeof res.headers['retry-after'] === 'string' ? res.headers['retry-after'] : undefined,
      );
      const message = refusal instanceof ProviderLimitError ? refusal.message : refusal.reason;
      deps.logger.warn(
        { chatId, status, said: refusal instanceof ProviderRefusal ? refusal.said : undefined },
        'direct call: flux refused',
      );
      finish({ message, retryable: status >= 500 || status === 429 || status === 408 });
    });
  });
  socket.on('error', (e) => {
    // `unexpected-response` carries the reason of a refused upgrade; this is the rest.
    const said = (e as NodeJS.ErrnoException).code ?? e.message;
    deps.logger.warn({ chatId, said }, 'direct call: flux socket error');
    setTimeout(() => finish({ message: `could not reach Deepgram (${said})`, retryable: true }), 0);
  });
  socket.on('close', (code) => {
    if (s.closedByDevice) return;
    finish({ message: `Deepgram closed the stream (code ${code})`, retryable: true });
  });
}

export function handleFluxAudio(
  event: PatchVoiceDirectFluxAudioEvent,
  deps: Pick<DirectFluxDeps, 'logger'>,
  sender: (e: WireEvent) => void,
): void {
  const early = opening.get(event.requestId);
  if (early) {
    early.push(event);
    return;
  }
  const s = sessions.get(event.requestId);
  if (!s || s.over) return;
  if (event.seq !== s.nextSeq) {
    deps.logger.warn({ seq: event.seq, wanted: s.nextSeq }, 'direct call: flux audio out of order');
    s.over = true;
    clearInterval(s.ping);
    clearTimeout(s.connectTimer);
    sessions.delete(s.requestId);
    s.socket.terminate();
    sender({
      type: 'patch.voice.direct_flux_closed',
      requestId: s.requestId,
      ok: false,
      retryable: true,
      error: { code: 'internal', message: 'the microphone audio arrived out of order' },
    });
    return;
  }
  s.nextSeq++;
  const bytes = Buffer.from(event.pcmBase64, 'base64');
  s.samples += Math.floor(bytes.length / 2);
  if (s.open) s.socket.send(bytes);
  else s.held.push(bytes);
}

/** The device hung up, muted or paused: Flux is told to finish and the stream is closed. */
export function handleFluxClose(event: PatchVoiceDirectFluxCloseEvent): void {
  if (opening.delete(event.requestId)) return;
  const s = sessions.get(event.requestId);
  if (!s) return;
  s.closedByDevice = true;
  s.over = true;
  clearInterval(s.ping);
  clearTimeout(s.connectTimer);
  sessions.delete(s.requestId);
  try {
    if (s.open) s.socket.send(JSON.stringify({ type: 'CloseStream' }));
    s.socket.close();
  } catch {
    s.socket.terminate();
  }
}

/** Every stream on this host is closed (the host is going down). */
export function closeAllFluxStreams(): void {
  for (const s of [...sessions.values()])
    handleFluxClose({
      type: 'patch.voice.direct_flux_close',
      requestId: s.requestId,
      chatId: s.chatId,
    });
}
