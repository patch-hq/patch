// audioSession — the surface side of the voice audio plane (spec/07).
//
// G5 owns the surface-side voice UX; the host-side STT/TTS/VAD pipeline is
// E1. This module is the glue: it mints a one-shot voice token via
// `POST /api/voice/token`, opens the host's per-session audio WSS
// (`/audio/<sessionId>`), streams mic PCM16 (16 kHz mono) out as binary frames,
// plays the host's TTS PCM16 (24 kHz mono) back through the speaker, and
// dispatches the JSON control frames (transcript partial/final, tts chunk/end,
// barge-in, error) to callbacks the voiceStore wires up.
//
// Audio capture/playback uses the Web Audio API. NO FALLBACK: if mic access is
// denied or a backend frame is malformed we surface the error to the caller
// rather than silently degrading.

import {
  AUDIO_NOTICE_CODES,
  AUDIO_WHOLE_SENTENCE_CODES,
  decodeAudio,
  heartbeatEcho,
  type AudioCallLogEvent,
  type AudioEvent,
  type AudioHeartbeatEvent,
  type AudioSessionRole,
  type AudioSessionMode,
  type AudioSessionStateName,
  type AudioVideoFrameEvent,
  type AudioVideoStateEvent,
  type AudioCostWarningEvent,
  type AudioDirectSessionEvent,
} from '@patch/wire/audio';
import { api, ApiError } from '../api/rest.js';
import { loadCredential, decodeSurfaceClaims } from './credential.js';
import { openFeatureSetup } from './featureSetup.js';
import { createPcm16Downsampler, MIC_SAMPLE_RATE } from './pcmDownsample.js';
import { holdAudio } from './audioHold.js';
import { silentAudioContext } from './silentAudioContext.js';
import { openDirectOpenAI, type DirectOpenAI } from './openaiDirect.js';

export { MIC_SAMPLE_RATE };
/** Host TTS sample rate (Kokoro streams 24 kHz mono — spec/07, E1 build-context). */
export const TTS_SAMPLE_RATE = 24_000;
/** 30 ms @ 16 kHz = 480 samples per mic frame (E1 build-context). */
export const MIC_FRAME_SAMPLES = 480;
/** How much microphone is held while the host decides how the call's audio goes: about ten seconds. */
const MAX_HELD_MIC_FRAMES = 300;

export interface AudioSessionCallbacks {
  /** Live STT transcript (italic, updates as the user speaks). */
  onTranscriptPartial(text: string): void;
  /**
   * Final STT transcript for the utterance. `addressed` is false when a quiet
   * session heard it but did NOT send it (spec/07 § Session modes) — the surface
   * shows it as heard-but-not-sent rather than echoing it into the chat.
   */
  onTranscriptFinal(text: string, addressed: boolean): void;
  /**
   * Turn-cycle state transition (`audio.state`). Optional: a voice NOTE has no
   * phase indicator to drive, a sustained session does.
   */
  onState?(state: AudioSessionStateName, sessionId: string): void;
  /**
   * The session's id, the moment its token is minted and before the host has
   * it: a call ended or failed from here on has a session to end on the host.
   */
  onSessionId?(sessionId: string): void;
  /** Host began streaming a TTS reply (agent is speaking). */
  onTtsStart(): void;
  /** A chunk of the reply's audio arrived; `queuedMs` of speech is waiting to play. */
  onReplyAudio?(queuedMs: number): void;
  /** The host's heartbeat on a call (spec/07 § A dropped call comes back). */
  onHeartbeat?(frame: AudioHeartbeatEvent): void;
  /** Host finished (or barge-in halted) the TTS reply. */
  onTtsEnd(bargedIn: boolean): void;
  /** Host detected the user speaking over the agent: TTS was cut. */
  onBargeIn(): void;
  /** Smoothed input level 0..1 for the waveform visualiser. */
  onLevel(level: number): void;
  /** Fatal session error (auth, concurrency cap, backend unavailable, …). */
  onError(message: string): void;
  /** A failure the call carries on through (`AUDIO_NOTICE_CODES`): shown, not hung up on. */
  onNotice?(message: string): void;
  /** The voice agent passed a request to the chat's agent (it plays the passed to agent sound). */
  onPassedToAgent?(): void;
  /** A provider's session limit ended its session and the call went on in a new one. */
  onCallSwitched?(): void;
  /** The call's cost passed a multiple of the warning amount, or the shut-off is near (spec/07 § Spend guards). */
  onCostWarning?(frame: AudioCostWarningEvent): void;
  /** The voice agent moved the call to another chat (spec/07 § A call stays on its chat). */
  onChatSwitched?(chatId: string): void;
  /** WSS closed (clean or otherwise), with the close reason when one was given. */
  onClose(reason?: string): void;
}

export interface OpenAudioSessionOpts {
  chatId: string;
  role: AudioSessionRole;
  callbacks: AudioSessionCallbacks;
  /** Mode a call opens in (spec/07 § Session modes). Defaults to live. */
  mode?: AudioSessionMode;
  /** The account's address word, which an address-gated session uses. */
  addressWord?: string;
  /** Move the chat's call from another surface to this one (spec/07 § A call can move between devices). */
  takeOver?: boolean;
  /** Redialling a call that dropped: the session it was last live on (spec/07 § A dropped call comes back). */
  resumes?: string;
  /** Why the agent rang, on a call answering its `patch_call`: the voice opens with it. */
  callReason?: string;
  /**
   * Whether to capture the microphone. False opens a session that only plays —
   * the `auto-notify` interrupt of spec/07 § Speaking with no session open,
   * which must not hold the mic so a podcast can keep playing underneath.
   */
  withMic?: boolean;
  /**
   * Open no audio output. For a session that only listens — composer
   * dictation's live preview — so it doesn't wake the output device for
   * speech it will never play (lib/silentAudioContext.ts). Speech that
   * arrives anyway is reported through `onError`, not dropped.
   */
  silent?: boolean;
  /** Test seam: inject a WebSocket factory + a media-stream factory. */
  deps?: AudioSessionDeps;
}

/**
 * The model hears the real room: echo cancellation on (it must not hear its own
 * voice), noise suppression and automatic gain off. All three are explicit.
 */
export const VOICE_CALL_MIC: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: false,
  autoGainControl: false,
};

export interface AudioSessionDeps {
  WebSocketImpl?: typeof WebSocket;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  AudioContextImpl?: typeof AudioContext;
  /** Resolve `/audio/<id>` to an absolute ws(s) URL. Defaults to same-origin. */
  resolveAudioUrl?: (path: string) => string;
  /** Test seams for a call the surface runs with the provider itself (openaiDirect.ts). */
  RTCPeerConnectionImpl?: typeof RTCPeerConnection;
  fetchImpl?: typeof fetch;
}

/** A live audio session. Surface keeps a handle to mute / end / inspect it. */
export interface AudioSession {
  readonly sessionId: string;
  readonly chatId: string;
  /** Stop sending mic frames (agent still speaks). */
  setMuted(muted: boolean): void;
  /** Flip the open session's turn-taking policy (spec/07 § Session modes). */
  setSessionMode(mode: AudioSessionMode): void;
  /** Ask the host to synthesise and play `text`, with no chat turn behind it. */
  speak(text: string): void;
  /**
   * Push one frame of already-16 kHz PCM16 mic audio up the session. For a
   * session opened with `withMic: false` because the caller is already
   * capturing the microphone for its own reasons and must not open a second
   * capture of it — composer dictation records the authoritative clip locally
   * and feeds the same samples here purely to get live partials back.
   */
  sendPcm(pcm: Int16Array): void;
  /**
   * Dictation on a streaming engine: the user has stopped. The host flushes
   * the engine and answers with one `audio.transcript_final`.
   */
  finishDictation(): void;
  /** True while muted. */
  isMuted(): boolean;
  /** Send a line frame (a call log); false when the socket is not open. */
  send(
    frame: AudioHeartbeatEvent | AudioCallLogEvent | AudioVideoFrameEvent | AudioVideoStateEvent,
  ): boolean;
  /** Tear the session down: send session_end (unless `lost` or `ended`), stop mic, close WSS. */
  end(reason?: string): void;
}

function defaultResolveAudioUrl(path: string): string {
  // `path` is the server-returned `/audio/<sessionId>`. In production the
  // host audio plane is reached same-origin through Caddy; in dev the Vite
  // `/audio` proxy forwards to the host's audio port. Either way we mount it
  // on the current origin's ws(s):// scheme.
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${path}`;
}

/**
 * The desktop app writes what a call's audio ran on into its own log (`~/.patch/logs/ui.log`):
 * the microphone, the output, and the processing the browser actually applied. A call that
 * misbehaves (a barge-in that never lands) is then traceable to the device. Outside the desktop
 * app there is no log to write to, and nothing is done.
 */
async function logCallAudio(stream: MediaStream, audioCtx: AudioContext): Promise<void> {
  const bridge = (window as { patch?: { logCallAudio?: (detail: string) => void } }).patch;
  if (bridge?.logCallAudio === undefined) return;
  const track = stream.getAudioTracks()[0];
  const settings = track?.getSettings() ?? {};
  let output = 'unknown';
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const sinkId = (audioCtx as { sinkId?: unknown }).sinkId;
    const wanted = typeof sinkId === 'string' && sinkId !== '' ? sinkId : 'default';
    output =
      devices.find((d) => d.kind === 'audiooutput' && d.deviceId === wanted)?.label ?? 'unknown';
  } catch (err) {
    output = `unreadable (${(err as Error).message})`;
  }
  bridge.logCallAudio(
    [
      `mic="${track?.label ?? 'none'}"`,
      `out="${output}"`,
      `echoCancellation=${String(settings.echoCancellation)}`,
      `autoGainControl=${String(settings.autoGainControl)}`,
      `noiseSuppression=${String(settings.noiseSuppression)}`,
      `micRate=${String(settings.sampleRate)}`,
      `ctxRate=${audioCtx.sampleRate}`,
    ].join(' '),
  );
}

/**
 * Open a voice audio session against the host. Resolves once the WSS is open
 * and the `audio.session_start` control frame has been sent and mic capture has
 * started. Rejects (and cleans up) on mint failure, mic-permission denial, or
 * WSS open failure.
 */
export async function openAudioSession(opts: OpenAudioSessionOpts): Promise<AudioSession> {
  const { chatId, role, callbacks } = opts;
  const deps = opts.deps ?? {};
  const WS = deps.WebSocketImpl ?? WebSocket;
  const resolveUrl = deps.resolveAudioUrl ?? defaultResolveAudioUrl;
  const getMedia =
    deps.getUserMedia ?? ((c: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(c));
  const AudioCtx =
    deps.AudioContextImpl ??
    ((window as unknown as { AudioContext?: typeof AudioContext }).AudioContext as
      | typeof AudioContext
      | undefined);
  if (!AudioCtx) throw new Error('Web Audio API unavailable');

  // 1. Identity (accountId/surfaceId) — required in the session_start frame.
  // accountId comes from /api/auth/me; the surfaceId is read from our own
  // credential JWT (the authenticated identity, always present), NOT from
  // me.surface — the server only populates me.surface when its in-memory
  // registry already knows this surface, so relying on it crashed the audio
  // session for a freshly-paired surface (NO FALLBACK on a missing surfaceId).
  const me = await api.me();
  const surface = decodeSurfaceClaims();
  if (!surface) {
    throw new Error('audio session: no surface credential — cannot open a voice session');
  }
  // 2. Mint a one-shot token bound to this surface + chat.
  const minted = await api.voiceToken(chatId, role).catch((e: unknown) => {
    // The server names an away host in `message`; the bare code is no use to read.
    const body = e instanceof ApiError ? (e.body as { message?: unknown } | null) : null;
    if (typeof body?.message === 'string') throw new Error(body.message);
    throw e;
  });
  callbacks.onSessionId?.(minted.sessionId);

  // 3. Mic capture — skipped entirely for a play-only session, which must not
  // hold the microphone (spec/07 § Speaking with no session open).
  const withMic = opts.withMic !== false;
  const silent = opts.silent === true;
  // A session that listens or speaks pauses other audio for its length. A
  // silent, mic-less one (a preview fed by a recorder that already holds) does neither.
  const release = withMic || !silent ? holdAudio() : () => {};
  let stream: MediaStream | null;
  try {
    stream = withMic ? await getMedia({ audio: VOICE_CALL_MIC }) : null;
  } catch (e) {
    release();
    throw e;
  }
  const audioCtx = silent ? silentAudioContext(AudioCtx) : new AudioCtx();
  // A fresh AudioContext starts `suspended` unless created inside a user-gesture
  // handler. The voice gestures (press-and-hold / tap-toggle / hotkey) ARE user
  // gestures, but the async `await api.me()` / `await api.voiceToken()` above
  // breaks out of the gesture's synchronous call stack, so Chrome no longer
  // treats the context as gesture-initiated and leaves it suspended. A
  // suspended context never fires `onaudioprocess`, so NO mic PCM is ever
  // streamed — the host's STT sees silence and the live transcript stays
  // empty. Explicitly resume; await it so capture is genuinely running before
  // we resolve. NO FALLBACK: a context that refuses to resume is a hard error.
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }
  if (stream) void logCallAudio(stream, audioCtx);
  const source = stream ? audioCtx.createMediaStreamSource(stream) : null;
  // ScriptProcessor is deprecated but universally available and works in
  // headless test browsers; an AudioWorklet would be the modern path but is
  // not required for the surface-side gesture/transcript UX G5 owns.
  const BUFFER = 2048;
  const processor = withMic ? audioCtx.createScriptProcessor(BUFFER, 1, 1) : null;

  let muted = false;
  let closed = false;
  // Which way a call's audio goes is the host's to say, by the first frame it sends
  // (other than its heartbeat): `audio.direct_session` is a call this surface runs
  // with the provider itself (spec/07 § Direct provider sessions), anything else is
  // the relay. Until then the microphone is held, and goes up the socket on a relay.
  let transport: 'pending' | 'relay' | 'direct' = role === 'voice-call' ? 'pending' : 'relay';
  const heldMic: ArrayBuffer[] = [];
  let direct: DirectOpenAI | null = null;
  let levelTimer: ReturnType<typeof setInterval> | undefined;

  const ws: WebSocket = new WS(resolveUrl(minted.audioUrl));
  ws.binaryType = 'arraybuffer';

  // TTS playback scheduling: queue 24 kHz PCM16 chunks and play them back to
  // back so the agent's voice is continuous.
  let playHead = 0;
  function playTts(pcm: Int16Array): void {
    const buf = audioCtx.createBuffer(1, pcm.length, TTS_SAMPLE_RATE);
    const ch = buf.getChannelData(0);
    /* v8 ignore next -- `i < pcm.length` is the loop invariant, so `pcm[i]` is always defined; the `?? 0` only exists to satisfy noUncheckedIndexedAccess. */
    for (let i = 0; i < pcm.length; i++) ch[i] = (pcm[i] ?? 0) / 32768;
    const node = audioCtx.createBufferSource();
    node.buffer = buf;
    node.connect(audioCtx.destination);
    const now = audioCtx.currentTime;
    const startAt = Math.max(now, playHead);
    node.start(startAt);
    playHead = startAt + buf.duration;
    scheduled.add(node);
    node.onended = (): void => void scheduled.delete(node);
  }
  // Every chunk handed to the audio context but not yet finished. The context
  // keeps playing a chunk once it is scheduled, so a barge-in has to stop each one.
  const scheduled = new Set<AudioBufferSourceNode>();
  function stopTts(): void {
    for (const node of scheduled) {
      node.onended = null;
      node.stop();
      node.disconnect();
    }
    scheduled.clear();
    playHead = audioCtx.currentTime;
  }
  // How long the audio already scheduled still has to play. The host sends a
  // synthesised utterance faster than real time (Kokoro hands over the whole
  // sentence at once), so `tts_end` arrives while the speech is still playing.
  const unplayedMs = (): number => Math.max(0, (playHead - audioCtx.currentTime) * 1000);
  // A `tts_end` that arrived early waits here until its speech has been heard.
  let pendingEnd: { timer: ReturnType<typeof setTimeout>; fire: () => void } | undefined;
  function flushPendingEnd(): void {
    if (!pendingEnd) return;
    const { timer, fire } = pendingEnd;
    pendingEnd = undefined;
    clearTimeout(timer);
    fire();
  }

  // Mic → PCM16 16 kHz binary frames + level metering for the waveform.
  const downsample = createPcm16Downsampler(audioCtx.sampleRate);
  if (processor)
    processor.onaudioprocess = (e: AudioProcessingEvent): void => {
      if (closed || muted || ws.readyState !== WS.OPEN) return;
      const input = e.inputBuffer.getChannelData(0);
      // RMS level for the visualiser.
      let sumSq = 0;
      /* v8 ignore next -- `i < input.length` is the loop invariant, so `input[i]` is always defined; the `?? 0` only exists to satisfy noUncheckedIndexedAccess. */
      for (let i = 0; i < input.length; i++) sumSq += (input[i] ?? 0) ** 2;
      const rms = Math.sqrt(sumSq / input.length);
      callbacks.onLevel(Math.min(1, rms * 4));
      const pcm = downsample(input).buffer as ArrayBuffer;
      if (transport === 'pending') {
        if (heldMic.length >= MAX_HELD_MIC_FRAMES) {
          callbacks.onError('the voice did not answer the call in time');
          return;
        }
        heldMic.push(pcm);
        return;
      }
      if (transport === 'direct') return;
      ws.send(pcm);
    };
  const sink = audioCtx.createGain();
  if (source && processor) {
    source.connect(processor);
    // ScriptProcessor only fires while connected to the destination; route it
    // through a muted gain node so we don't loop the mic back to the speaker.
    sink.gain.value = 0;
    processor.connect(sink);
    sink.connect(audioCtx.destination);
  }

  // One "end now" for the session: an End, a lost line, a failure or a host
  // close drops whatever is queued and stops at once. Only the agent's own
  // hang-up (`ended_by_agent`, said after its goodbye) lets queued speech play
  // out, as does a spoken alert's natural finish (its `tts_end` is held back
  // until the speech has been heard, so nothing is left to drop by then).
  function cleanup(drain = false): void {
    if (closed) return;
    closed = true;
    if (pendingEnd) clearTimeout(pendingEnd.timer);
    pendingEnd = undefined;
    if (levelTimer !== undefined) clearInterval(levelTimer);
    direct?.close();
    release();
    try {
      processor?.disconnect();
      source?.disconnect();
      sink.disconnect();
    } catch {
      /* best-effort */
    }
    if (stream) for (const t of stream.getTracks()) t.stop();
    // Closing the context drops whatever it has not yet played.
    const closeCtx = (): void => void audioCtx.close().catch(() => {});
    const wait = drain ? unplayedMs() : 0;
    if (wait > 0) setTimeout(closeCtx, wait);
    else closeCtx();
  }

  ws.addEventListener('message', (evt: MessageEvent) => {
    // Nothing more is played once the session has ended: frames still in flight are dropped.
    if (closed) return;
    if (typeof evt.data !== 'string') {
      // Binary frame = TTS PCM16 @ 24 kHz.
      const ab = evt.data instanceof ArrayBuffer ? evt.data : null;
      if (ab) {
        // Guard odd byteLength (E1 build-context: never assume alignment).
        const usable = ab.byteLength - (ab.byteLength % 2);
        if (silent) {
          callbacks.onError('speech arrived on a session opened without audio output');
          return;
        }
        playTts(new Int16Array(ab.slice(0, usable)));
        callbacks.onReplyAudio?.(Math.max(0, (playHead - audioCtx.currentTime) * 1000));
      }
      return;
    }
    let frame: AudioEvent;
    try {
      frame = decodeAudio(evt.data);
    } catch (err) {
      callbacks.onError(`malformed audio frame: ${(err as Error).message}`);
      return;
    }
    // Every session answers the host's heartbeat, whatever it is: the host
    // judges this device by what it hears (spec/07 § A dropped call comes back).
    if (frame.type === 'audio.heartbeat' && ws.readyState === WS.OPEN) {
      ws.send(JSON.stringify(heartbeatEcho(frame)));
    }
    if (transport === 'pending' && frame.type !== 'audio.heartbeat') {
      if (frame.type === 'audio.direct_session') {
        transport = 'direct';
        heldMic.length = 0;
        startDirect(frame);
        return;
      }
      transport = 'relay';
      for (const pcm of heldMic.splice(0)) ws.send(pcm);
    }
    if (frame.type === 'audio.direct_tool_result' || frame.type === 'audio.direct_say') {
      direct?.onHostFrame(frame);
      return;
    }
    // A new utterance or a barge-in closes the previous one first, so the
    // surface sees every end, in order.
    if (frame.type === 'audio.tts_chunk' || frame.type === 'audio.barge_in') flushPendingEnd();
    if (frame.type === 'audio.tts_end' && frame.bargedIn !== true && unplayedMs() > 0) {
      flushPendingEnd();
      pendingEnd = {
        timer: setTimeout(flushPendingEnd, unplayedMs()),
        fire: () => dispatchFrame(frame, callbacks, stopTts),
      };
      return;
    }
    dispatchFrame(frame, callbacks, stopTts);
  });

  // The call runs between this surface and the provider: the microphone is the
  // provider's track, the voice is played by the browser, and what the chat needs
  // goes up the socket as frames.
  function startDirect(secret: AudioDirectSessionEvent): void {
    if (!stream) {
      callbacks.onError('a direct call needs the microphone');
      return;
    }
    try {
      processor?.disconnect();
    } catch {
      /* best-effort */
    }
    if (source) {
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      levelTimer = setInterval(() => {
        if (muted) return callbacks.onLevel(0);
        analyser.getFloatTimeDomainData(samples);
        let sumSq = 0;
        for (const v of samples) sumSq += v * v;
        callbacks.onLevel(Math.min(1, Math.sqrt(sumSq / samples.length) * 4));
      }, 50);
    }
    openDirectOpenAI({
      secret,
      stream,
      mode: opts.mode ?? 'call',
      ...(opts.addressWord !== undefined ? { addressWord: opts.addressWord } : {}),
      callbacks,
      send: (frame) => {
        if (closed || ws.readyState !== WS.OPEN) return false;
        ws.send(JSON.stringify(frame));
        return true;
      },
      ...(deps.RTCPeerConnectionImpl ? { RTCPeerConnectionImpl: deps.RTCPeerConnectionImpl } : {}),
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    }).then(
      (d) => {
        if (d === null) return;
        if (closed) return d.close();
        direct = d;
      },
      (err: Error) => callbacks.onError(`the call could not open with OpenAI: ${err.message}`),
    );
  }

  return await new Promise<AudioSession>((resolve, reject) => {
    let settled = false;
    const onOpen = (): void => {
      const start = {
        type: 'audio.session_start' as const,
        sessionId: minted.sessionId,
        accountId: me.account.accountId,
        surfaceId: surface.surfaceId,
        surfaceKind: 'web' as const,
        chatId,
        role,
        token: minted.token,
        ...(opts.mode !== undefined ? { mode: opts.mode } : {}),
        ...(opts.addressWord !== undefined ? { addressWord: opts.addressWord } : {}),
        ...(opts.takeOver === true ? { takeOver: true } : {}),
        ...(opts.resumes !== undefined ? { resumes: opts.resumes } : {}),
        ...(opts.callReason !== undefined ? { callReason: opts.callReason } : {}),
      };
      ws.send(JSON.stringify(start));
      settled = true;
      resolve({
        sessionId: minted.sessionId,
        chatId,
        setMuted(m: boolean): void {
          muted = m;
          // On a direct call the provider hears the track itself, so muting switches it off.
          if (transport === 'direct')
            for (const t of stream?.getAudioTracks() ?? []) t.enabled = !m;
        },
        isMuted(): boolean {
          return muted;
        },
        speak(text: string): void {
          if (ws.readyState !== WS.OPEN) return;
          ws.send(JSON.stringify({ type: 'audio.speak', sessionId: minted.sessionId, text }));
        },
        send(frame): boolean {
          if (closed || ws.readyState !== WS.OPEN) return false;
          // Pictures go to the provider itself on a direct call, never through the host.
          if (frame.type === 'audio.video_frame' && transport === 'direct') {
            direct?.onVideoFrame(frame);
            return true;
          }
          if (frame.type === 'audio.video_state' && transport === 'direct') {
            direct?.onVideoState(frame.on);
            return true;
          }
          ws.send(JSON.stringify(frame));
          return true;
        },
        finishDictation(): void {
          if (closed || ws.readyState !== WS.OPEN) return;
          ws.send(JSON.stringify({ type: 'audio.dictation_finish', sessionId: minted.sessionId }));
        },
        sendPcm(pcm: Int16Array): void {
          if (closed || ws.readyState !== WS.OPEN) return;
          ws.send(pcm.buffer as ArrayBuffer);
        },
        setSessionMode(mode: AudioSessionMode): void {
          if (ws.readyState !== WS.OPEN) return;
          direct?.setMode(mode);
          ws.send(
            JSON.stringify({
              type: 'audio.mode',
              sessionId: minted.sessionId,
              mode,
            }),
          );
        },
        end(reason?: string): void {
          // `lost` (the line dropped: the host must see a drop to hold the call) and
          // `ended` (the call ended through the server, spec/07 § Ending a call)
          // say nothing on the socket.
          if (reason !== 'lost' && reason !== 'ended' && ws.readyState === WS.OPEN) {
            try {
              ws.send(
                JSON.stringify({
                  type: 'audio.session_end',
                  sessionId: minted.sessionId,
                  ...(reason ? { reason } : {}),
                }),
              );
            } catch {
              /* best-effort */
            }
          }
          cleanup();
          ws.close();
        },
      });
    };
    ws.addEventListener('open', onOpen);
    ws.addEventListener('error', () => {
      if (!settled) {
        cleanup();
        reject(new Error('audio WSS failed to open'));
      }
    });
    ws.addEventListener('close', (ev: CloseEvent) => {
      cleanup(ev.reason === 'ended_by_agent');
      callbacks.onClose(ev.reason || undefined);
    });
  });
}

function dispatchFrame(frame: AudioEvent, cb: AudioSessionCallbacks, stopTts: () => void): void {
  switch (frame.type) {
    case 'audio.state':
      cb.onState?.(frame.state, frame.sessionId);
      return;
    case 'audio.transcript_partial':
      cb.onTranscriptPartial(frame.text);
      return;
    case 'audio.transcript_final':
      cb.onTranscriptFinal(frame.text, frame.addressed !== false);
      return;
    case 'audio.tts_chunk':
      cb.onTtsStart();
      return;
    case 'audio.tts_end':
      cb.onTtsEnd(frame.bargedIn === true);
      return;
    case 'audio.barge_in':
      // User spoke over the agent: cut local playback immediately so the user
      // never experiences a hung audio session (spec/07 ## Barge-in).
      stopTts();
      cb.onBargeIn();
      return;
    case 'audio.heartbeat':
      cb.onHeartbeat?.(frame);
      return;
    case 'audio.passed_to_agent':
      cb.onPassedToAgent?.();
      return;
    case 'audio.call_switched':
      cb.onCallSwitched?.();
      return;
    case 'audio.cost_warning':
      cb.onCostWarning?.(frame);
      return;
    case 'audio.chat_switched':
      cb.onChatSwitched?.(frame.chatId);
      return;
    case 'audio.error':
      // The host has no voice component: first use, so the setup window opens.
      if (frame.code === 'voice_component_missing') openFeatureSetup('voice');
      if (AUDIO_NOTICE_CODES.has(frame.code)) {
        cb.onNotice?.(frame.message);
        return;
      }
      // Some messages are already the whole sentence (what is wrong, where to
      // fix it); every other code keeps its code prefix.
      cb.onError(
        AUDIO_WHOLE_SENTENCE_CODES.has(frame.code) || frame.code === 'voice_component_missing'
          ? frame.message
          : `${frame.code}: ${frame.message}`,
      );
      return;
    default:
      // session_start/end + pcm16 envelopes are not surface-inbound here.
      return;
  }
}

/** True iff a credential is present — voice requires an authed surface. */
export function hasVoiceCredential(): boolean {
  return loadCredential() !== null;
}
