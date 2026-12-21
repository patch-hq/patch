import type { WebSocket } from 'ws';
import {
  decodeAudio,
  modeRequiresAddress,
  type AudioEvent,
  type AudioSessionStartEvent,
} from '@patch/wire/audio';
import { admit, decodeFailure, verifyStart, type JtiReplayGuard } from './admission.js';
import { Connection } from './connection.js';
import { micSilentMessage } from './micLevel.js';
import { isDirectSession } from './openai-direct.js';
import { startSession, type StartDeps } from './sessionStart.js';
import { isCall } from './sessionTable.js';
import { takesVideo } from './voice-session-like.js';

export interface RouterDeps extends StartDeps {
  replay: JtiReplayGuard;
}

/** Frames that name a session must name the one this connection is on. */
const SESSION_BOUND = new Set([
  'audio.video_frame',
  'audio.video_state',
  'audio.state',
  'audio.direct_tool_call',
  'audio.direct_transcript',
  'audio.direct_usage',
  'audio.direct_error',
  'audio.speak',
  'audio.mode',
  'audio.session_end',
  'audio.dictation_finish',
]);

/** Route one connection's frames: the first admits it and opens a session, the rest drive that session. */
export function handleConnection(d: RouterDeps, ws: WebSocket, urlSessionId: string): void {
  const { log, table, life } = d;
  const conn = new Connection(ws, urlSessionId, log, life);
  let pcmSamples: number | undefined;
  /** True from the first session_start until its token is verified; frames that arrive meanwhile wait. */
  let verifying = false;
  const waiting: Array<[Buffer | string, boolean]> = [];

  ws.on('message', async (data: Buffer | string, isBinary: boolean) => {
    if (verifying) {
      // `ws` reuses the buffer behind `data` once this handler returns.
      waiting.push([typeof data === 'string' ? data : Buffer.from(data), isBinary]);
      return;
    }
    await onFrame(data, isBinary);
    if (ws.readyState !== ws.OPEN) waiting.length = 0;
    for (const [queued, binary] of waiting.splice(0)) await onFrame(queued, binary);
  });

  ws.on('close', () => {
    if (!conn.claims) return;
    const active = table.get(conn.key);
    if (active !== undefined) {
      life.socketClosed(ws, active);
    } else if (conn.callId !== undefined && conn.dialledSession !== undefined) {
      // Refused after it was dialled (a missing key, the cap): the call has no session coming.
      d.opts.calls.sessionEnded(conn.callId, conn.dialledSession, 'refused');
    }
  });

  ws.on('error', (err: Error) => {
    log.warn({ err: err.message }, 'audio: ws error');
  });

  async function onFrame(data: Buffer | string, isBinary: boolean): Promise<void> {
    const from = table.get(conn.key);
    if (from !== undefined && from.io.link.socket === ws) from.lastInboundAt = Date.now();
    if (isBinary) return onMic(data as Buffer);
    let parsed: AudioEvent;
    try {
      parsed = decodeAudio(data);
    } catch (err) {
      const failure = decodeFailure(err);
      log.warn({ err: (err as Error).message, code: failure.code }, 'audio: decode failed');
      return conn.refuse(failure);
    }
    if (!conn.started) {
      if (parsed.type !== 'audio.session_start') {
        return conn.refuse({
          code: 'invalid_frame',
          message: 'first frame must be audio.session_start',
        });
      }
      return onStart(parsed);
    }
    const named = (parsed as { sessionId?: string }).sessionId;
    if (SESSION_BOUND.has(parsed.type) && named !== undefined && named !== urlSessionId) {
      return conn.refuse({
        code: 'invalid_frame',
        message: `${parsed.type} sessionId mismatch with this session`,
      });
    }
    onControl(parsed);
  }

  async function onStart(start: AudioSessionStartEvent): Promise<void> {
    conn.declared = { chatId: start.chatId, surfaceKind: start.surfaceKind };
    if (start.sessionId !== urlSessionId) {
      return conn.refuse({ code: 'invalid_frame', message: 'sessionId mismatch with URL path' });
    }
    verifying = true;
    const verified = await verifyStart(d.opts, start).finally(() => {
      verifying = false;
    });
    if ('refused' in verified) return conn.refuse(verified.refused);
    if (ws.readyState !== ws.OPEN) return;
    const refused = admit(d.opts, d.replay, verified.claims, start);
    if (refused !== null) return conn.refuse(refused);
    conn.claims = verified.claims;
    startSession(d, conn, verified.claims, start);
  }

  function onMic(buf: Buffer): void {
    if (!conn.started) {
      return conn.refuse({ code: 'invalid_frame', message: 'binary frame before session_start' });
    }
    if (pcmSamples !== undefined && buf.byteLength / 2 !== pcmSamples) {
      log.debug(
        { expected: pcmSamples, got: buf.byteLength / 2 },
        'audio: pcm sample-count mismatch; using actual',
      );
    }
    pcmSamples = undefined;
    if ((buf.byteLength & 1) !== 0) {
      return conn.refuse({
        code: 'invalid_frame',
        message: 'pcm16 binary frame has odd byte length',
      });
    }
    // `ws` delivers frames as views into a pooled buffer whose offset may be odd, which an
    // Int16Array view rejects: copy then. The consumer copies the frame into its own ring either way.
    /* v8 ignore start: the odd-offset arm depends on `ws`'s internal buffer pool and can't be forced from a client */
    const pcm =
      (buf.byteOffset & 1) === 0
        ? new Int16Array(buf.buffer, buf.byteOffset, buf.byteLength >>> 1)
        : new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    /* v8 ignore stop */
    const live = table.get(conn.key);
    // Mic frames show the user is at this surface, muted or not.
    if (live) live.lastActivityAt = Date.now();
    if (live?.kind === 'dictation') {
      try {
        live.dictation.onMicFrame(pcm);
      } catch (err) {
        log.warn({ err: (err as Error).message }, 'audio: mic frame error');
      }
      return;
    }
    if (live?.call?.mic.feed(pcm)) {
      log.error({ sessionId: live.id }, 'voice: the microphone is sending only digital silence');
      live.io.sendAudio({
        type: 'audio.error',
        code: 'mic_silent',
        message: micSilentMessage(live.init.surfaceKind),
        sessionId: live.id,
      });
    }
    const gate = live?.handsFree;
    if (live !== undefined && gate !== undefined) {
      gate.followUp.setSpeaking(live.session.getState() === 'speaking');
    }
    // In hands-free a provider engine hears nothing until an utterance has been judged addressed.
    if (live !== undefined && gate !== undefined && modeRequiresAddress(live.session.getMode())) {
      gate.gate ??= gate.make();
      gate.gate?.feed(pcm).catch((err: Error) => {
        log.warn({ err: err.message }, 'audio: hands-free gate error');
      });
    } else {
      void live?.session.onMicFrame(pcm).catch((err: Error) => {
        log.warn({ err: err.message }, 'audio: mic frame error');
      });
    }
  }

  function onControl(parsed: AudioEvent): void {
    const open = table.get(conn.key);
    const call = open !== undefined && isCall(open) ? open.session : undefined;
    // The provider session is read from the call's entry on every frame: a session limit swaps it.
    switch (parsed.type) {
      case 'audio.pcm16':
        pcmSamples = parsed.samples;
        break;
      case 'audio.video_frame':
        if (call !== undefined && takesVideo(call)) call.onVideoFrame(parsed);
        else {
          conn.tell(
            'video_unsupported',
            'This voice agent cannot take video. Pick Gemini or an OpenAI model that takes images in Settings → Voice calls.',
          );
        }
        break;
      case 'audio.video_state':
        if (call !== undefined && takesVideo(call)) call.onVideoState(parsed.on);
        break;
      case 'audio.state':
      case 'audio.direct_tool_call':
      case 'audio.direct_transcript':
      case 'audio.direct_usage':
      case 'audio.direct_error':
        // A call the surface runs with the provider itself reports to the host; a relayed session has nothing to hear.
        if (call === undefined || !isDirectSession(call)) {
          conn.tell(
            'invalid_frame',
            `${parsed.type} is only for a call the surface runs with the provider itself`,
          );
          break;
        }
        call.onDirectFrame(parsed);
        if (
          parsed.type === 'audio.state' &&
          parsed.state !== 'connecting' &&
          conn.callId !== undefined
        ) {
          d.opts.calls.live(conn.callId, urlSessionId);
        }
        break;
      case 'audio.speak':
        // An `auto-notify` interrupt on a surface that is not in a conversation: no chat turn, no reply path.
        warnIfDictation(open, parsed.type);
        void call?.speak(parsed.text).catch((err: Error) => {
          log.warn({ err: err.message, sessionId: urlSessionId }, 'audio: speak failed');
        });
        break;
      case 'audio.mode':
        warnIfDictation(open, parsed.type);
        call?.setMode(parsed.mode);
        break;
      case 'audio.session_end': {
        // A voice note commits on the gesture end: flush the buffered utterance as one user turn before
        // closing. A call ends with no final turn, and `cancelled` drops without committing.
        const committed = parsed.reason === 'committed' && open?.init.role === 'voice-note';
        const finish = (): void => life.closeSocket(ws, 'surface_finished');
        if (committed && open !== undefined && isCall(open)) {
          void open.session
            .finalizeNote()
            .catch((err: Error) => {
              log.warn({ err: err.message }, 'audio: voice-note finalize error');
            })
            .finally(finish);
        } else {
          if (committed) {
            log.warn(
              { sessionId: urlSessionId },
              'audio: a streaming dictation ends with dictation_finish, not a note commit',
            );
          }
          finish();
        }
        break;
      }
      case 'audio.dictation_finish':
        if (open?.kind !== 'dictation') {
          conn.tell(
            'invalid_frame',
            'dictation_finish is only for a dictation on a streaming engine',
          );
          break;
        }
        void open.dictation.finish().catch((err: Error) => {
          log.warn({ err: err.message, sessionId: urlSessionId }, 'audio: dictation finish failed');
        });
        break;
      case 'audio.heartbeat':
        open?.heartbeat?.echoed(parsed.n);
        break;
      case 'audio.call_log':
        // The surface's own account of the call; entries may be about an earlier session of the same call.
        // Absent once the host is shutting down: the session is gone and so is its log.
        if (open === undefined) break;
        open.callLog = [...(open.callLog ?? []), ...parsed.entries];
        log.info(
          {
            sessionId: urlSessionId,
            surfaceKind: open.init.surfaceKind,
            entries: parsed.entries,
            ...(parsed.dropped !== undefined ? { dropped: parsed.dropped } : {}),
          },
          'audio: call log',
        );
        break;
      default:
        // Other frames are surface-emitted but unused by the host.
        break;
    }
  }

  function warnIfDictation(open: ReturnType<typeof table.get>, frame: string): void {
    if (open?.kind === 'dictation') {
      log.warn({ sessionId: urlSessionId, frame }, 'audio: a call-only frame on a dictation');
    }
  }
}
