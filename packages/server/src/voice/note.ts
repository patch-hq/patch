// Voice-note upload route (spec/07 § End-to-end voice transport —
// "Voice note (single utterance)", Mobile).
//
// On mobile a streaming PCM tap isn't available, so the surface records the
// note locally and uploads it as ONE file to `POST /api/voice/note`
// (multipart: `chatId` + `audio` m4a). This route:
//   1. verifies the surface credential (same gate as the sibling /api routes),
//   2. hands the clip to the host — which owns Whisper — over the host
//      link, correlated by `requestId` exactly like `/api/skills`
//      (`patch.voice_note.transcribe_*`), and awaits the transcript,
//   3. injects the turn — the optional `prefix` field (text already typed into
//      the composer the note was started from) followed by the transcript — as
//      the target chat's next user turn via a `chat.input` tagged
//      `source: { kind: 'voice-app', surfaceKind: 'mobile' }`
//      (the host prepends `[voice • mobile]` — see specialThreads
//      `voicePrefixForSource`), exactly as a streamed note would land, and
//   4. returns `{ ok: true, transcript, text }` — `transcript` is what Whisper
//      heard, `text` is the turn as injected.
//
// NO FALLBACK: a missing/invalid/revoked credential → 401; an unknown chat →
// 404; the host being silent → 504; a transcription failure surfaces the
// host's typed error (`unsupported_format` → 400, else 502). The note is
// NEVER silently dropped.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { PassThrough } from 'node:stream';
import { z } from 'zod';
import { CLOUD_STT_ENGINES, CLOUD_TTS_ENGINES, DirectTtsSound } from '@patch/wire/direct-call';
import {
  FLUX_EAGER_EOT_THRESHOLD_MAX,
  FLUX_EAGER_EOT_THRESHOLD_MIN,
  FLUX_EOT_THRESHOLD_MAX,
  FLUX_EOT_THRESHOLD_MIN,
  FLUX_EOT_TIMEOUT_MS_MAX,
  FLUX_EOT_TIMEOUT_MS_MIN,
} from '@patch/wire/flux';
import type { Logger } from 'pino';
import {
  DirectCallUsage,
  VOICE_APP_FORBIDDEN,
  type VoiceAppSurfaceKind,
  type WireEvent,
} from '@patch/wire';
import type { Registry } from '../registry.js';
import type { Roster } from '../roster.js';
import type { HostLink } from '../host-link.js';
import { authed } from '../http/authed.js';
import type { SurfaceCalls } from './surface-calls.js';

/**
 * A clip is minutes of speech, uploaded and transcribed in one request, so it
 * needs far longer than the short utterances the shorter timeouts are sized for.
 */
const TRANSCRIBE_REQUEST_TIMEOUT_MS = 150_000;
/**
 * A turn check is asked at a pause in speech, so a slow answer is a pause the
 * speaker notices.
 */
const TURN_CHECK_TIMEOUT_MS = 10_000;
/** Reject clips larger than this before spending a host round-trip on them. */
const MAX_CLIP_BYTES = 25 * 1024 * 1024;
/** One utterance or one sentence: a cloud engine answers in a second or two. */
const DIRECT_SPEECH_TIMEOUT_MS = 30_000;
/**
 * A direct call's speech that failed (the engine refused, or the host never
 * answered). Not 502/504: Cloudflare, which fronts the public address, swaps an
 * origin's 502 and 504 for its own HTML page, so the call bar would say
 * "HTTP 502" instead of the engine's words. The `error` code says which.
 */
const DIRECT_FAILED_STATUS = 424;

/**
 * The kind a direct call is tagged with for the host. Patch Voice calls exactly as the
 * phone app does, so its calls are the phone's (spec/07 § Voice-only app); null for a
 * surface that does not make direct calls.
 */
function directCallKind(kind: string | undefined): VoiceAppSurfaceKind | null {
  if (kind === 'voice-app') return 'mobile';
  return kind === 'web' || kind === 'desktop' || kind === 'mobile' ? kind : null;
}

const VALID_SURFACE_KINDS: readonly VoiceAppSurfaceKind[] = ['web', 'desktop', 'mobile'];
function normaliseSurfaceKind(raw: string | undefined): VoiceAppSurfaceKind {
  // Default 'mobile' for back-compat: the mobile surface (the original caller)
  // does not send the field. Web/desktop send their own kind so the host tags
  // the turn `[voice • web]` / `[voice • desktop]` rather than lying "mobile".
  if (raw === undefined) return 'mobile';
  return VALID_SURFACE_KINDS.includes(raw as VoiceAppSurfaceKind)
    ? (raw as VoiceAppSurfaceKind)
    : 'mobile';
}

export interface VoiceNoteRouteDeps {
  logger: Logger;
  registry: Registry;
  roster: Roster;
  hostLink: HostLink;
  idGenerator: () => string;
  /** Override the wait for the host's transcript (tests). */
  transcribeTimeoutMs?: number;
  /** Override the wait for a direct call's cloud speech (tests). */
  directSpeechTimeoutMs?: number;
  /** Which calls each surface holds, for holding a voice-only app to its own calls. */
  surfaceCalls: Pick<SurfaceCalls, 'startDirect' | 'endDirect' | 'holdsDirect'>;
}

export function registerVoiceNoteRoute(app: FastifyInstance, deps: VoiceNoteRouteDeps): void {
  const isVoiceApp = (surfaceId: string): boolean =>
    deps.registry.getSurface(surfaceId)?.surfaceKind === 'voice-app';

  /**
   * A voice-only app may use a direct call's routes only inside a call it began on
   * this chat (spec/07 § What its credential can do): `start`, from this surface,
   * and not yet ended or abandoned. Any other credential is not held to it.
   * True when the request may go on (`end` lets the call go); otherwise the refusal is already sent.
   */
  function inOwnCall(
    reply: FastifyReply,
    route: string,
    surfaceId: string,
    chatId: string,
    callId?: string,
  ): boolean {
    if (!isVoiceApp(surfaceId)) return true;
    const calls = deps.surfaceCalls;
    const own =
      route === 'end'
        ? calls.endDirect(surfaceId, chatId, callId)
        : calls.holdsDirect(surfaceId, chatId, callId);
    if (own) return true;
    deps.logger.warn(
      { route, surfaceId, chatId, ...(callId === undefined ? {} : { callId }) },
      'voice-only app refused: no direct call of its own on this chat',
    );
    void reply.code(403).send(VOICE_APP_FORBIDDEN);
    return false;
  }

  // Correlate `patch.voice_note.transcribe_response` frames back to the
  // awaiting HTTP call (same pattern as secrets/skills/files RPCs).
  const pending = new Map<
    string,
    {
      resolve: (ev: Extract<WireEvent, { type: 'patch.voice_note.transcribe_response' }>) => void;
      timeout: NodeJS.Timeout;
    }
  >();
  deps.hostLink.onEvent((event: WireEvent) => {
    if (event.type !== 'patch.voice_note.transcribe_response') return;
    const w = pending.get(event.requestId);
    if (!w) return;
    pending.delete(event.requestId);
    clearTimeout(w.timeout);
    w.resolve(event);
  });

  function awaitHost(
    surfaceId: string,
    build: (requestId: string) => WireEvent,
  ): Promise<Extract<WireEvent, { type: 'patch.voice_note.transcribe_response' }> | 'timeout'> {
    const requestId = deps.idGenerator();
    return new Promise((resolveP) => {
      const timeout = setTimeout(() => {
        pending.delete(requestId);
        resolveP('timeout');
      }, deps.transcribeTimeoutMs ?? TRANSCRIBE_REQUEST_TIMEOUT_MS);
      pending.set(requestId, { resolve: resolveP, timeout });
      deps.hostLink.send(surfaceId, build(requestId));
    });
  }

  // Shared multipart parser for both routes: an optional `chatId` field, an
  // optional `surfaceKind` field, and the `audio` file (whose extension/mimetype
  // picks m4a vs wav). Returns `{ error }` for a non-multipart / malformed body.
  async function parseAudio(req: FastifyRequest): Promise<
    | { error: string }
    | {
        chatId?: string;
        audio?: Buffer;
        format: 'm4a' | 'wav';
        surfaceKindRaw?: string;
        prefix?: string;
        localId?: string;
        engine?: string;
      }
  > {
    if (!req.isMultipart()) return { error: 'expected multipart/form-data' };
    let chatId: string | undefined;
    let audio: Buffer | undefined;
    let surfaceKindRaw: string | undefined;
    let prefix: string | undefined;
    let localId: string | undefined;
    let engine: string | undefined;
    let format: 'm4a' | 'wav' = 'm4a';
    try {
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          if (part.fieldname !== 'audio') {
            // Drain unexpected files so the stream doesn't stall.
            await part.toBuffer();
            continue;
          }
          audio = await part.toBuffer();
          // `?? ''`: defensive only — @fastify/multipart types `filename`/
          // `mimetype` as always-`string` for a file-type part (busboy uses
          // filename presence to decide file vs field), so this default is
          // unreachable via a real multipart upload.
          /* v8 ignore next 2 */
          const name = (part.filename ?? '').toLowerCase();
          const mime = (part.mimetype ?? '').toLowerCase();
          if (name.endsWith('.wav') || mime.includes('wav')) format = 'wav';
          else format = 'm4a';
        } else if (part.fieldname === 'chatId') {
          chatId = String(part.value);
        } else if (part.fieldname === 'surfaceKind') {
          surfaceKindRaw = String(part.value);
        } else if (part.fieldname === 'prefix') {
          prefix = String(part.value);
        } else if (part.fieldname === 'localId') {
          localId = String(part.value);
        } else if (part.fieldname === 'engine') {
          engine = String(part.value);
        }
      }
    } catch (err) {
      return { error: `invalid multipart body: ${(err as Error).message}` };
    }
    return {
      chatId,
      audio,
      format,
      surfaceKindRaw,
      prefix,
      ...(localId !== undefined && localId !== '' ? { localId } : {}),
      ...(engine !== undefined ? { engine } : {}),
    };
  }

  // Hand a clip to the host (it owns Whisper) and await the transcript, mapping
  // the host's typed outcome onto an HTTP shape. Shared by both routes.
  async function transcribe(
    surfaceId: string,
    surfaceKind: VoiceAppSurfaceKind,
    format: 'm4a' | 'wav',
    audio: Buffer,
    engine?: 'whisper',
  ): Promise<{ ok: true; transcript: string } | { ok: false; status: number; body: object }> {
    const audioBase64 = audio.toString('base64');
    const result = await awaitHost(surfaceId, (requestId) => ({
      type: 'patch.voice_note.transcribe_request',
      requestId,
      surfaceKind,
      surfaceId,
      format,
      audioBase64,
      ...(engine !== undefined ? { engine } : {}),
    }));
    if (result === 'timeout') {
      deps.logger.warn('voice: host transcription timed out');
      return { ok: false, status: 504, body: { error: 'daemon_timeout' } };
    }
    if (!result.ok || typeof result.transcript !== 'string') {
      const code = result.error?.code ?? 'internal';
      const status = code === 'unsupported_format' ? 400 : 502;
      return {
        ok: false,
        status,
        body: { error: code, message: result.error?.message ?? 'transcription failed' },
      };
    }
    return { ok: true, transcript: result.transcript };
  }

  app.post(
    '/api/voice/note',
    authed(deps.registry, async (req, reply, auth) => {
      const parsed = await parseAudio(req);
      if ('error' in parsed) return reply.code(400).send({ error: parsed.error });
      const { chatId, audio, format } = parsed;
      const surfaceKind = normaliseSurfaceKind(parsed.surfaceKindRaw);
      const prefix = parsed.prefix ?? '';

      if (!chatId || chatId.length === 0) {
        return reply.code(400).send({ error: 'chatId is required' });
      }
      if (!audio || audio.byteLength === 0) {
        return reply.code(400).send({ error: 'audio file is required' });
      }
      // Unreachable via HTTP: @fastify/multipart's own `fileSize` limit (app.ts,
      // registered at the same 25MB ceiling this route was sized for) always
      // truncates/rejects an oversized part first, landing in the parse `catch`
      // above with a 400, so `audio.byteLength` can never exceed this here.
      /* v8 ignore next 3 */
      if (audio.byteLength > MAX_CLIP_BYTES) {
        return reply.code(413).send({ error: 'audio clip too large' });
      }

      // NO SILENT FALLBACK (mirrors /send-to, /voice/token): a note for an
      // unknown chatId must be rejected, not transcribed-then-dropped.
      if (!(await deps.roster.get(chatId))) {
        return reply.code(404).send({ error: `chat not found: ${chatId}` });
      }

      const result = await transcribe(auth.surfaceId, surfaceKind, format, audio);
      if (!result.ok) return reply.code(result.status).send(result.body);

      // The surface may have had text already typed into the composer the note was
      // started from (spec/07 § 1. Voice note — the new-chat composer's mic). That
      // text LEADS the turn and the transcript is appended to it, one space
      // between, the same join dictation uses. An empty side of the join is simply
      // absent — never a bare space, never a dropped half.
      const text = [prefix.trim(), result.transcript.trim()].filter((p) => p.length > 0).join(' ');
      // Nothing was said: there is no turn to give the agent, and the surface tells the person from the empty transcript.
      if (text === '') return reply.code(200).send({ ok: true, transcript: '', text });

      // Inject it as the chat's next user turn. The server is one of
      // the two legitimate attachers of `source` (the voice-device
      // hook, and this route); it goes straight to the host link (not the surface
      // ingress path, which strips `source`). The host prepends `[voice • <kind>]`.
      if (!inOwnCall(reply, 'turn', auth.surfaceId, chatId)) return reply;
      deps.hostLink.send(auth.surfaceId, {
        type: 'chat.input',
        chatId,
        message: text,
        // A surface that mints its own id gets the same turn when it sends the note again.
        localId: parsed.localId ?? deps.idGenerator(),
        source: { kind: 'voice-app', surfaceKind },
      });

      // `transcript` is what Whisper heard; `text` is the turn that was actually
      // injected. The caller echoes `text`, so its local bubble matches the
      // persisted turn and reconciles against it instead of duplicating.
      return reply.code(200).send({ ok: true, transcript: result.transcript, text });
    }),
  );

  const pendingTurn = new Map<
    string,
    {
      resolve: (ev: Extract<WireEvent, { type: 'patch.voice.turn_check_response' }>) => void;
      timeout: NodeJS.Timeout;
    }
  >();
  deps.hostLink.onEvent((event: WireEvent) => {
    if (event.type !== 'patch.voice.turn_check_response') return;
    const w = pendingTurn.get(event.requestId);
    if (!w) return;
    pendingTurn.delete(event.requestId);
    clearTimeout(w.timeout);
    w.resolve(event);
  });

  // POST /api/voice/turn-check — dictation mode (spec/07 § Dictation mode)
  // asks, at a short silence, whether the speaker has finished. The host runs
  // Smart Turn on the clip so far and answers with a probability.
  app.post(
    '/api/voice/turn-check',
    authed(deps.registry, async (req, reply, auth) => {
      const parsed = await parseAudio(req);
      if ('error' in parsed) return reply.code(400).send({ error: parsed.error });
      const { audio, format } = parsed;
      if (!audio || audio.byteLength === 0) {
        return reply.code(400).send({ error: 'audio file is required' });
      }
      if (format !== 'wav') return reply.code(400).send({ error: 'a turn check takes a WAV clip' });
      /* v8 ignore next 3 -- same @fastify/multipart fileSize guard as /voice/note. */
      if (audio.byteLength > MAX_CLIP_BYTES) {
        return reply.code(413).send({ error: 'audio clip too large' });
      }
      const requestId = deps.idGenerator();
      const result = await new Promise<
        Extract<WireEvent, { type: 'patch.voice.turn_check_response' }> | 'timeout'
      >((resolveP) => {
        const timeout = setTimeout(() => {
          pendingTurn.delete(requestId);
          resolveP('timeout');
        }, TURN_CHECK_TIMEOUT_MS);
        pendingTurn.set(requestId, { resolve: resolveP, timeout });
        deps.hostLink.send(auth.surfaceId, {
          type: 'patch.voice.turn_check_request',
          requestId,
          audioBase64: audio.toString('base64'),
        });
      });
      if (result === 'timeout') {
        deps.logger.warn('voice: host turn check timed out');
        return reply.code(504).send({
          error: 'daemon_timeout',
          message: 'the host did not answer the turn check — it may need updating',
        });
      }
      if (!result.ok || result.probability === undefined) {
        const code = result.error?.code ?? 'internal';
        return reply.code(code === 'unsupported_format' ? 400 : 502).send({
          error: code,
          message: result.error?.message ?? 'turn check failed',
        });
      }
      return reply.code(200).send({ ok: true, probability: result.probability });
    }),
  );

  // POST /api/voice/transcribe — transcribe ONLY (no chat injection). The
  // composer mic (spec/C1) records a clip and drops the recognised text into the
  // composer input for the user to edit before sending, so the turn must NOT be
  // submitted here. Same auth gate + host round-trip as /voice/note, minus the
  // chatId + chat.input inject.
  app.post(
    '/api/voice/transcribe',
    authed(deps.registry, async (req, reply, auth) => {
      const parsed = await parseAudio(req);
      if ('error' in parsed) return reply.code(400).send({ error: parsed.error });
      const { audio, format } = parsed;
      const surfaceKind = normaliseSurfaceKind(parsed.surfaceKindRaw);
      if (parsed.engine !== undefined && parsed.engine !== 'whisper') {
        return reply.code(400).send({ error: `unknown engine: ${parsed.engine}` });
      }

      if (!audio || audio.byteLength === 0) {
        return reply.code(400).send({ error: 'audio file is required' });
      }
      /* v8 ignore next 3 -- same @fastify/multipart fileSize guard as /voice/note. */
      if (audio.byteLength > MAX_CLIP_BYTES) {
        return reply.code(413).send({ error: 'audio clip too large' });
      }

      const result = await transcribe(
        auth.surfaceId,
        surfaceKind,
        format,
        audio,
        parsed.engine === 'whisper' ? 'whisper' : undefined,
      );
      if (!result.ok) return reply.code(result.status).send(result.body);
      return reply.code(200).send({ ok: true, transcript: result.transcript });
    }),
  );

  // ---- Direct calls' cloud speech (spec/07 § Direct calls) ----
  //
  // A direct call runs on its device, but a cloud engine's key is on the
  // chat's host, never on the device. These two routes carry one utterance to
  // be read, or one piece of a reply to be spoken, to the chat's host and back.
  // A failure names the engine; nothing is answered by another engine.
  type DirectResponse = Extract<
    WireEvent,
    { type: 'patch.voice.direct_transcribe_response' | 'patch.voice.direct_speak_response' }
  >;
  const pendingDirect = new Map<
    string,
    { resolve: (ev: DirectResponse) => void; timeout: NodeJS.Timeout }
  >();
  /** Streamed speaks waiting on their host: its audio chunks and then its answer. */
  const pendingStream = new Map<
    string,
    {
      chunk: (ev: Extract<WireEvent, { type: 'patch.voice.direct_speak_chunk' }>) => void;
      final: (ev: DirectResponse) => void;
    }
  >();
  /** Deepgram Flux streams open for a device, by session id (spec/07 § Direct calls). */
  const fluxStreams = new Map<
    string,
    {
      event: (e: Extract<WireEvent, { type: 'patch.voice.direct_flux_event' }>['event']) => void;
      closed: (e: Extract<WireEvent, { type: 'patch.voice.direct_flux_closed' }>) => void;
    }
  >();
  deps.hostLink.onEvent((event: WireEvent) => {
    if (event.type === 'patch.voice.direct_flux_event') {
      fluxStreams.get(event.requestId)?.event(event.event);
      return;
    }
    if (event.type === 'patch.voice.direct_flux_closed') {
      fluxStreams.get(event.requestId)?.closed(event);
      return;
    }
    if (event.type === 'patch.voice.direct_speak_chunk') {
      pendingStream.get(event.requestId)?.chunk(event);
      return;
    }
    if (
      event.type !== 'patch.voice.direct_transcribe_response' &&
      event.type !== 'patch.voice.direct_speak_response'
    ) {
      return;
    }
    const streaming = pendingStream.get(event.requestId);
    if (streaming) {
      streaming.final(event);
      return;
    }
    const w = pendingDirect.get(event.requestId);
    if (!w) return;
    pendingDirect.delete(event.requestId);
    clearTimeout(w.timeout);
    w.resolve(event);
  });
  function awaitDirect(
    surfaceId: string,
    build: (requestId: string) => WireEvent,
  ): Promise<DirectResponse | 'timeout'> {
    const requestId = deps.idGenerator();
    return new Promise((resolveP) => {
      const timeout = setTimeout(() => {
        pendingDirect.delete(requestId);
        resolveP('timeout');
      }, deps.directSpeechTimeoutMs ?? DIRECT_SPEECH_TIMEOUT_MS);
      pendingDirect.set(requestId, { resolve: resolveP, timeout });
      // `chatId` on the frame routes it to the chat's own host.
      deps.hostLink.send(surfaceId, build(requestId));
    });
  }
  function directFailure(
    reply: FastifyReply,
    result: DirectResponse | 'timeout',
    what: string,
  ): FastifyReply {
    if (result === 'timeout') {
      deps.logger.warn(`voice: host did not answer a direct call ${what}`);
      return reply.code(DIRECT_FAILED_STATUS).send({
        error: 'daemon_timeout',
        message: `the chat's host did not answer the ${what} — it may be offline or need updating`,
      });
    }
    const code = result.error?.code ?? 'internal';
    return reply.code(code === 'key_missing' ? 409 : DIRECT_FAILED_STATUS).send({
      error: code,
      message: result.error?.message ?? `${what} failed`,
      ...(result.error?.retryAfterMs !== undefined
        ? { retryAfterMs: result.error.retryAfterMs }
        : {}),
    });
  }

  const TranscribeBody = z
    .object({
      chatId: z.string().min(1),
      engine: z.enum(CLOUD_STT_ENGINES),
      model: z.string().min(1).optional(),
      /** 16 kHz mono PCM16 WAV, base64. */
      audioBase64: z.string().min(1),
    })
    .strict();

  // An utterance runs up to two minutes: ~5 MB as base64 WAV.
  app.post(
    '/api/voice/direct/transcribe',
    { bodyLimit: MAX_CLIP_BYTES },
    authed(deps.registry, async (req, reply, auth) => {
      const body = TranscribeBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
      if (!(await deps.roster.get(body.data.chatId))) {
        return reply.code(404).send({ error: `chat not found: ${body.data.chatId}` });
      }
      if (!inOwnCall(reply, 'transcribe', auth.surfaceId, body.data.chatId)) return reply;
      const result = await awaitDirect(auth.surfaceId, (requestId) => ({
        type: 'patch.voice.direct_transcribe_request',
        requestId,
        ...body.data,
      }));
      if (result === 'timeout' || !result.ok || !('transcript' in result)) {
        return directFailure(reply, result, 'transcription');
      }
      return reply
        .code(200)
        .send({ ok: true, transcript: result.transcript ?? '', costUsd: result.costUsd ?? null });
    }),
  );

  // ---- Deepgram Flux (spec/07 § Direct calls) ----
  //
  // The call's microphone is streamed to Flux through the chat's host, which holds
  // the key. `POST /api/voice/direct/flux` opens the stream and answers as
  // newline-delimited JSON for as long as it lives: `{sessionId}` first, then
  // `{event}` for each of Flux's, and `{error:{message,retryable}}` or `{done}` last.
  // `POST /api/voice/direct/flux/audio` feeds it the microphone in `seq` order.
  // Hanging up the first closes the stream. A host that stops answering is a
  // failure of its own: it says it is alive every few seconds while Flux is quiet.
  const FluxOpenBody = z
    .object({
      chatId: z.string().min(1),
      model: z.string().min(1),
      eotThreshold: z.number().min(FLUX_EOT_THRESHOLD_MIN).max(FLUX_EOT_THRESHOLD_MAX),
      eagerEotThreshold: z
        .number()
        .min(FLUX_EAGER_EOT_THRESHOLD_MIN)
        .max(FLUX_EAGER_EOT_THRESHOLD_MAX)
        .optional(),
      eotTimeoutMs: z.number().int().min(FLUX_EOT_TIMEOUT_MS_MIN).max(FLUX_EOT_TIMEOUT_MS_MAX),
    })
    .strict();
  const FLUX_HOST_SILENCE_MS = 20_000;
  /** Sessions by id: who opened them, so only that device can feed one. */
  const fluxOwners = new Map<string, { surfaceId: string; chatId: string }>();

  app.post(
    '/api/voice/direct/flux',
    authed(deps.registry, async (req, reply, auth) => {
      const body = FluxOpenBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
      const { chatId, ...params } = body.data;
      if (!(await deps.roster.get(chatId))) {
        return reply.code(404).send({ error: `chat not found: ${chatId}` });
      }
      if (!inOwnCall(reply, 'flux', auth.surfaceId, chatId)) return reply;
      const requestId = deps.idGenerator();
      const out = new PassThrough();
      let finished = false;
      let timer: NodeJS.Timeout | undefined;
      const line = (o: object): void => void out.write(`${JSON.stringify(o)}\n`);
      const end = (): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        fluxStreams.delete(requestId);
        fluxOwners.delete(requestId);
        out.end();
      };
      const arm = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          deps.hostLink.send(auth.surfaceId, {
            type: 'patch.voice.direct_flux_close',
            requestId,
            chatId,
          });
          line({
            error: {
              message: "the chat's host stopped answering — it may be offline or need updating",
              retryable: true,
            },
          });
          end();
        }, FLUX_HOST_SILENCE_MS);
      };
      fluxStreams.set(requestId, {
        event: (e) => {
          if (finished) return;
          arm();
          if (e.kind !== 'ping') line({ event: e });
        },
        closed: (e) => {
          if (finished) return;
          if (!e.ok) {
            deps.logger.warn(`voice: direct call flux failed — ${e.error?.message ?? 'unknown'}`);
            line({
              error: {
                message: e.error?.message ?? 'the stream failed',
                retryable: e.retryable ?? false,
                ...(e.error?.retryAfterMs !== undefined
                  ? { retryAfterMs: e.error.retryAfterMs }
                  : {}),
              },
            });
          } else {
            line({ done: true, audioSeconds: e.audioSeconds ?? null, costUsd: e.costUsd ?? null });
          }
          end();
        },
      });
      fluxOwners.set(requestId, { surfaceId: auth.surfaceId, chatId });
      reply
        .code(200)
        .header('content-type', 'application/x-ndjson')
        .header('cache-control', 'no-cache')
        .header('x-accel-buffering', 'no');
      void reply.send(out);
      // The device hung up, muted or paused: the host closes the stream.
      reply.raw.once('close', () => {
        if (finished) return;
        deps.hostLink.send(auth.surfaceId, {
          type: 'patch.voice.direct_flux_close',
          requestId,
          chatId,
        });
        finished = true;
        clearTimeout(timer);
        fluxStreams.delete(requestId);
        fluxOwners.delete(requestId);
        out.destroy();
      });
      line({ sessionId: requestId });
      arm();
      deps.hostLink.send(auth.surfaceId, {
        type: 'patch.voice.direct_flux_open',
        requestId,
        chatId,
        ...params,
      });
      return reply;
    }),
  );

  const FluxAudioBody = z
    .object({
      chatId: z.string().min(1),
      sessionId: z.string().min(1),
      seq: z.number().int().nonnegative(),
      /** 16 kHz mono PCM16, base64. */
      pcmBase64: z.string().min(1),
    })
    .strict();
  app.post(
    '/api/voice/direct/flux/audio',
    { bodyLimit: MAX_CLIP_BYTES },
    authed(deps.registry, async (req, reply, auth) => {
      const body = FluxAudioBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
      const owner = fluxOwners.get(body.data.sessionId);
      if (!owner || owner.surfaceId !== auth.surfaceId || owner.chatId !== body.data.chatId) {
        return reply
          .code(404)
          .send({ error: 'no_stream', message: 'that Flux stream is not open on this device' });
      }
      deps.hostLink.send(auth.surfaceId, {
        type: 'patch.voice.direct_flux_audio',
        requestId: body.data.sessionId,
        chatId: body.data.chatId,
        seq: body.data.seq,
        pcmBase64: body.data.pcmBase64,
      });
      return reply.code(204).send();
    }),
  );

  const SpeakBody = z
    .object({
      chatId: z.string().min(1),
      engine: z.enum(CLOUD_TTS_ENGINES),
      model: z.string().min(1),
      voice: z.string().min(1),
      sound: DirectTtsSound,
      text: z.string().min(1).max(5000),
      /** Answer as newline-delimited JSON as the audio arrives, rather than one body at the end. */
      stream: z.boolean().optional(),
    })
    .strict();

  /**
   * A streamed speak (spec/07 § Direct calls): the reply is newline-delimited
   * JSON, one `{pcmBase64, sampleRate}` per audio chunk as the host sends it,
   * then `{done: true, costUsd}` — or `{error: {code, message}}` if the engine
   * dies part-way. A failure before the first chunk is the ordinary JSON error
   * with its status. The host is told to stop the engine if the device hangs up.
   */
  function streamSpeak(
    surfaceId: string,
    reply: FastifyReply,
    data: z.infer<typeof SpeakBody>,
  ): Promise<FastifyReply> {
    const requestId = deps.idGenerator();
    const timeoutMs = deps.directSpeechTimeoutMs ?? DIRECT_SPEECH_TIMEOUT_MS;
    const out = new PassThrough();
    return new Promise((resolve) => {
      let started = false;
      let finished = false;
      let nextSeq = 0;
      let timer: NodeJS.Timeout | undefined;
      const line = (o: object): void => void out.write(`${JSON.stringify(o)}\n`);
      const begin = (): void => {
        if (started) return;
        started = true;
        reply
          .code(200)
          .header('content-type', 'application/x-ndjson')
          .header('cache-control', 'no-cache')
          .header('x-accel-buffering', 'no');
        void reply.send(out);
        resolve(reply);
      };
      const end = (): void => {
        finished = true;
        clearTimeout(timer);
        pendingStream.delete(requestId);
        out.end();
      };
      const fail = (code: string, message: string): void => {
        if (finished) return;
        if (started) {
          line({ error: { code, message } });
          end();
          return;
        }
        finished = true;
        clearTimeout(timer);
        pendingStream.delete(requestId);
        out.destroy();
        deps.logger.warn(`voice: direct call speech failed — ${message}`);
        resolve(
          reply
            .code(code === 'key_missing' ? 409 : DIRECT_FAILED_STATUS)
            .send({ error: code, message }),
        );
      };
      const failFrom = (ev: DirectResponse): void =>
        fail(ev.error?.code ?? 'internal', ev.error?.message ?? 'speech failed');
      const arm = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          cancelHost();
          fail(
            'daemon_timeout',
            "the chat's host did not answer the speech — it may be offline or need updating",
          );
        }, timeoutMs);
      };
      const cancelHost = (): void => {
        deps.hostLink.send(surfaceId, {
          type: 'patch.voice.direct_speak_cancel',
          requestId,
          chatId: data.chatId,
        });
      };
      const chunk = (pcmBase64: string): void => {
        begin();
        line({ pcmBase64, sampleRate: 24000 });
      };
      pendingStream.set(requestId, {
        chunk: (ev) => {
          if (finished) return;
          if (ev.seq !== nextSeq) {
            cancelHost();
            fail(
              'internal',
              `the host's audio arrived out of order (${ev.seq}, wanted ${nextSeq})`,
            );
            return;
          }
          nextSeq++;
          arm();
          chunk(ev.pcmBase64);
        },
        final: (ev) => {
          if (finished) return;
          if (!ev.ok) {
            failFrom(ev);
            return;
          }
          if (!started) {
            fail('engine_failed', 'it returned no audio');
            return;
          }
          line({ done: true, costUsd: ev.costUsd ?? null });
          end();
        },
      });
      // The device hung up before the reply ended: the host stops the engine.
      reply.raw.once('close', () => {
        if (finished) return;
        cancelHost();
        finished = true;
        clearTimeout(timer);
        pendingStream.delete(requestId);
        out.destroy();
        resolve(reply);
      });
      arm();
      deps.hostLink.send(surfaceId, {
        type: 'patch.voice.direct_speak_request',
        requestId,
        ...data,
      });
    });
  }

  app.post(
    '/api/voice/direct/speak',
    authed(deps.registry, async (req, reply, auth) => {
      const body = SpeakBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
      if (!(await deps.roster.get(body.data.chatId))) {
        return reply.code(404).send({ error: `chat not found: ${body.data.chatId}` });
      }
      if (!inOwnCall(reply, 'speak', auth.surfaceId, body.data.chatId)) return reply;
      if (body.data.stream === true) return streamSpeak(auth.surfaceId, reply, body.data);
      const result = await awaitDirect(auth.surfaceId, (requestId) => ({
        type: 'patch.voice.direct_speak_request',
        requestId,
        ...body.data,
      }));
      if (result === 'timeout' || !result.ok || !('pcmBase64' in result) || !result.pcmBase64) {
        return directFailure(reply, result, 'speech');
      }
      return reply.code(200).send({
        ok: true,
        pcmBase64: result.pcmBase64,
        sampleRate: 24000,
        costUsd: result.costUsd ?? null,
      });
    }),
  );

  // A direct call has opened on its device (spec/07 § Call lines): the chat's host
  // leaves the quiet `Call started` line.
  const StartBody = z.object({ chatId: z.string().min(1), callId: z.string().min(1) }).strict();
  app.post(
    '/api/voice/direct/start',
    authed(deps.registry, async (req, reply, auth) => {
      const body = StartBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
      if (!(await deps.roster.get(body.data.chatId))) {
        return reply.code(404).send({ error: `chat not found: ${body.data.chatId}` });
      }
      // Only a voice-only app is held to its own calls, so only its calls are kept.
      if (isVoiceApp(auth.surfaceId)) {
        deps.surfaceCalls.startDirect(auth.surfaceId, body.data.chatId, body.data.callId);
      }
      deps.hostLink.send(auth.surfaceId, {
        type: 'patch.voice.direct_call_start',
        chatId: body.data.chatId,
        callId: body.data.callId,
      });
      return reply.code(200).send({ ok: true });
    }),
  );

  // Where a direct call's device would carry on reading (spec/07 § A call can move
  // between devices): the call's host keeps it, so a move picks up from there.
  const ReadingBody = z
    .object({
      chatId: z.string().min(1),
      callId: z.string().min(1),
      seq: z.number().int().nonnegative(),
      offset: z.number().int().nonnegative(),
    })
    .strict();
  app.post(
    '/api/voice/direct/reading',
    authed(deps.registry, async (req, reply, auth) => {
      const body = ReadingBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
      if (!(await deps.roster.get(body.data.chatId))) {
        return reply.code(404).send({ error: `chat not found: ${body.data.chatId}` });
      }
      if (!inOwnCall(reply, 'reading', auth.surfaceId, body.data.chatId, body.data.callId)) {
        return reply;
      }
      deps.hostLink.send(auth.surfaceId, {
        type: 'patch.voice.direct_call_reading',
        chatId: body.data.chatId,
        callId: body.data.callId,
        surfaceId: auth.surfaceId,
        seq: body.data.seq,
        offset: body.data.offset,
      });
      return reply.code(200).send({ ok: true });
    }),
  );

  // How long a direct call's turns took on its device, written to the chat's host log
  // so a slow call can be read afterwards (spec/07 § Direct calls).
  const TimingBody = z
    .object({
      chatId: z.string().min(1),
      callId: z.string().min(1).optional(),
      lines: z
        .array(z.object({ at: z.number().int().nonnegative(), line: z.string().min(1).max(500) }))
        .min(1)
        .max(200),
    })
    .strict();
  app.post(
    '/api/voice/direct/timing',
    authed(deps.registry, async (req, reply, auth) => {
      const body = TimingBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
      if (!(await deps.roster.get(body.data.chatId))) {
        return reply.code(404).send({ error: `chat not found: ${body.data.chatId}` });
      }
      if (!inOwnCall(reply, 'timing', auth.surfaceId, body.data.chatId, body.data.callId)) {
        return reply;
      }
      deps.hostLink.send(auth.surfaceId, {
        type: 'patch.voice.direct_call_timing',
        chatId: body.data.chatId,
        ...(body.data.callId === undefined ? {} : { callId: body.data.callId }),
        surfaceKind:
          directCallKind(deps.registry.getSurface(auth.surfaceId)?.surfaceKind) ?? 'unknown',
        lines: body.data.lines,
      });
      return reply.code(200).send({ ok: true });
    }),
  );

  // A direct call has ended on its device (spec/07 § Call cost): the chat's host
  // prices what the device counted its cloud engines were sent and writes the
  // call's line into the chat. The surface kind is the authenticated surface's.
  const EndBody = z
    .object({
      chatId: z.string().min(1),
      /** The call's record: every part of one call is one line (spec/07 § Call lines). */
      callId: z.string().min(1).optional(),
      startedAt: z.number().int().nonnegative(),
      usage: DirectCallUsage,
    })
    .strict();
  app.post(
    '/api/voice/direct/end',
    authed(deps.registry, async (req, reply, auth) => {
      const body = EndBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
      const { chatId, callId, startedAt, usage } = body.data;
      if (!(await deps.roster.get(chatId))) {
        return reply.code(404).send({ error: `chat not found: ${chatId}` });
      }
      const registered = deps.registry.getSurface(auth.surfaceId)?.surfaceKind;
      const kind = directCallKind(registered);
      if (kind === null) {
        return reply
          .code(400)
          .send({ error: `a ${registered ?? 'unknown'} surface cannot make a direct call` });
      }
      const endedAt = Date.now();
      if (startedAt > endedAt) return reply.code(400).send({ error: 'startedAt is in the future' });
      if (!inOwnCall(reply, 'end', auth.surfaceId, chatId, callId)) return reply;
      deps.hostLink.send(auth.surfaceId, {
        type: 'patch.voice.direct_call_end',
        chatId,
        callId: callId ?? deps.idGenerator(),
        surfaceKind: kind,
        startedAt,
        endedAt,
        usage,
      });
      return reply.code(200).send({ ok: true });
    }),
  );

  // A direct call's words, read on the device, become the chat's next user turn
  // tagged `[voice • <kind>]` (spec/07 § Direct calls). A surface never sets a
  // voice `source` itself (ChatInputSource), so the server attaches it here from
  // the authenticated surface's own kind. Mid-turn it queues like typed input.
  const TurnBody = z.object({ chatId: z.string().min(1), text: z.string().min(1) }).strict();
  app.post(
    '/api/voice/direct/turn',
    authed(deps.registry, async (req, reply, auth) => {
      const body = TurnBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
      const { chatId } = body.data;
      const text = body.data.text.trim();
      if (text === '') return reply.code(400).send({ error: 'text is empty' });
      if (!(await deps.roster.get(chatId))) {
        return reply.code(404).send({ error: `chat not found: ${chatId}` });
      }
      const registered = deps.registry.getSurface(auth.surfaceId)?.surfaceKind;
      const kind = directCallKind(registered);
      if (kind === null) {
        return reply
          .code(400)
          .send({ error: `a ${registered ?? 'unknown'} surface cannot make a direct call` });
      }
      if (!inOwnCall(reply, 'turn', auth.surfaceId, chatId)) return reply;
      deps.hostLink.send(auth.surfaceId, {
        type: 'chat.input',
        chatId,
        message: text,
        localId: deps.idGenerator(),
        source: { kind: 'voice-app', surfaceKind: kind },
      });
      return reply.code(200).send({ ok: true, text });
    }),
  );
}
