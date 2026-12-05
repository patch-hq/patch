// An OpenAI Realtime call the surface runs itself (spec/07 § Direct provider
// sessions).
//
// The host minted a short-lived client secret with the instructions, voice and
// tools fixed in it. This opens the provider session over WebRTC with it, the
// way OpenAI documents: the microphone is a track, the voice comes back as a
// track played by the browser (echo cancellation, jitter buffering, and
// stopping and truncating what is said when the user speaks over it are the
// browser's and the provider's own), and the events go over the `oai-events`
// data channel. What is left for this module is what the call needs from the
// chat: tool calls go to the host and its answers come back, pushes arrive as
// text to speak about, and the transcript and usage are reported for the chat's
// record and the call's cost.

import {
  DEFAULT_ADDRESS_WORD,
  isAddressed,
  modeRequiresAddress,
  type AudioDirectSayEvent,
  type AudioDirectSessionEvent,
  type AudioDirectToolResultEvent,
  type AudioSessionMode,
  type AudioSessionStateName,
  type AudioVideoFrameEvent,
} from '@patch/wire/audio';
import type { AudioSessionCallbacks } from './audioSession.js';

const CALLS_URL = 'https://api.openai.com/v1/realtime/calls';

type Send = (frame: Record<string, unknown>) => boolean;

export interface DirectOpenAIOpts {
  secret: AudioDirectSessionEvent;
  /** The microphone, already captured with echo cancellation on. */
  stream: MediaStream;
  mode: AudioSessionMode;
  addressWord?: string;
  callbacks: AudioSessionCallbacks;
  /** Send a frame to the host on the audio WSS. */
  send: Send;
  /** Test seams. */
  RTCPeerConnectionImpl?: typeof RTCPeerConnection;
  fetchImpl?: typeof fetch;
  createAudio?: () => HTMLAudioElement;
}

export interface DirectOpenAI {
  /** The host's frames for this call. */
  onHostFrame(frame: AudioDirectToolResultEvent | AudioDirectSayEvent): void;
  setMode(mode: AudioSessionMode): void;
  onVideoFrame(frame: AudioVideoFrameEvent): void;
  onVideoState(on: boolean): void;
  close(): void;
}

interface ServerEvent {
  type: string;
  item_id?: string;
  item?: { id?: string; content?: Array<{ transcript?: string }> };
  delta?: string;
  transcript?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  error?: { message?: string; code?: string };
  response?: {
    status?: string;
    status_details?: { error?: { message?: string; code?: string }; reason?: string } | null;
    usage?: Record<string, unknown>;
  };
}

/** Resolves with the open call, or null when it could not open (the host has been told and ends the call). */
export async function openDirectOpenAI(opts: DirectOpenAIOpts): Promise<DirectOpenAI | null> {
  const { secret, callbacks: cb, send } = opts;
  const sessionId = secret.sessionId;
  const PC = opts.RTCPeerConnectionImpl ?? RTCPeerConnection;
  const pc = new PC();
  const audio = opts.createAudio ? opts.createAudio() : new Audio();
  audio.autoplay = true;
  pc.ontrack = (e: RTCTrackEvent): void => {
    audio.srcObject = e.streams[0] ?? null;
    void audio.play().catch((err: Error) => cb.onError(`the voice could not play: ${err.message}`));
  };
  for (const track of opts.stream.getAudioTracks()) pc.addTrack(track, opts.stream);
  const dc = pc.createDataChannel('oai-events');

  let mode = opts.mode;
  let closed = false;
  let state: AudioSessionStateName = 'connecting';
  const setState = (next: AudioSessionStateName): void => {
    if (closed || state === next) return;
    state = next;
    cb.onState?.(next, sessionId);
    send({ type: 'audio.state', sessionId, state: next });
  };
  const sendEvent = (ev: Record<string, unknown>): void => {
    if (closed || dc.readyState !== 'open') return;
    dc.send(JSON.stringify(ev));
  };
  const fail = (code: string | undefined, message: string): void => {
    send({ type: 'audio.direct_error', sessionId, ...(code ? { code } : {}), message });
  };

  // --- one response at a time -------------------------------------------------
  // Realtime runs one response at a time, so a reply asked for during one (a tool
  // result, a push, a hand-off's answer) waits its turn; plain "answer the
  // conversation" requests coalesce, since one reply covers every item added.
  let responseInFlight = false;
  const responseQueue: Record<string, unknown>[] = [];
  let unconfirmed: Record<string, unknown> | undefined;
  const requestResponse = (msg: Record<string, unknown> = { type: 'response.create' }): void => {
    if (closed) return;
    if (responseInFlight) {
      const plain = msg['response'] === undefined;
      if (!(plain && responseQueue.some((q) => q['response'] === undefined)))
        responseQueue.push(msg);
      return;
    }
    responseInFlight = true;
    unconfirmed = msg;
    sendEvent(msg);
  };
  const sendNextResponse = (): void => {
    const next = responseQueue.shift();
    if (next) requestResponse(next);
  };

  // --- what the user said -----------------------------------------------------
  const userWords = new Map<string, string>();
  let lastSpokeAt: number | undefined;
  const addressed = (text: string): boolean =>
    isAddressed(
      text,
      opts.addressWord ?? DEFAULT_ADDRESS_WORD,
      lastSpokeAt === undefined ? undefined : Date.now() - lastSpokeAt,
    );
  const reportUser = (itemId: string, text: string, final: boolean): void =>
    void send({ type: 'audio.direct_transcript', sessionId, role: 'user', itemId, text, final });

  // --- what the voice said ----------------------------------------------------
  const replyWords = new Map<string, string>();
  let speaking = false;
  let replyItemId: string | undefined;
  const reportReply = (itemId: string, text: string, final: boolean, cut = false): void =>
    void send({
      type: 'audio.direct_transcript',
      sessionId,
      role: 'assistant',
      itemId,
      text,
      final,
      ...(cut ? { cut: true } : {}),
    });
  const speakingEnded = (bargedIn: boolean): void => {
    if (!speaking) return;
    speaking = false;
    lastSpokeAt = Date.now();
    cb.onTtsEnd(bargedIn);
    if (!responseInFlight) setState('listening');
  };

  const onEvent = (ev: ServerEvent): void => {
    switch (ev.type) {
      case 'session.created':
      case 'session.updated':
        return;
      case 'error': {
        // A response was asked for while the server's own turn detection started one:
        // what we asked for goes again when it finishes.
        if (ev.error?.code === 'conversation_already_has_active_response') {
          responseInFlight = true;
          if (unconfirmed) responseQueue.unshift(unconfirmed);
          unconfirmed = undefined;
          return;
        }
        fail(
          ev.error?.code,
          `OpenAI Realtime error${ev.error?.code ? ` (${ev.error.code})` : ''}: ${ev.error?.message ?? 'unknown'}`,
        );
        return;
      }
      case 'input_audio_buffer.speech_started':
        setState('transcribing');
        // The provider has already stopped its reply and truncated it to what was
        // played; stop showing it as speaking, and ask it what was heard for the chat.
        if (speaking && !modeRequiresAddress(mode)) {
          const cutItem = replyItemId;
          speakingEnded(true);
          cb.onBargeIn();
          if (cutItem !== undefined)
            sendEvent({ type: 'conversation.item.retrieve', item_id: cutItem });
        }
        return;
      case 'conversation.item.retrieved': {
        const id = ev.item?.id;
        const heard = ev.item?.content?.map((c) => c.transcript ?? '').join('') ?? '';
        if (id !== undefined && replyWords.has(id)) {
          reportReply(id, heard, true, true);
          replyWords.delete(id);
        }
        return;
      }
      case 'conversation.item.input_audio_transcription.delta': {
        const id = ev.item_id ?? '';
        const text = (userWords.get(id) ?? '') + (ev.delta ?? '');
        userWords.set(id, text);
        cb.onTranscriptPartial(text);
        // Hands-free: words not addressed to Patch never reach the chat.
        if (!modeRequiresAddress(mode) || addressed(text)) reportUser(id, text, false);
        return;
      }
      case 'conversation.item.input_audio_transcription.completed': {
        const id = ev.item_id ?? '';
        const text = (ev.transcript ?? '').trim();
        userWords.delete(id);
        const toPatch = !modeRequiresAddress(mode) || text.length === 0 || addressed(text);
        cb.onTranscriptFinal(text, toPatch);
        if (!toPatch) {
          // Heard, not for us: never a turn, and never context either.
          sendEvent({ type: 'conversation.item.delete', item_id: id });
          reportUser(id, '', true);
          if (state === 'transcribing') setState('listening');
          return;
        }
        reportUser(id, text, true);
        if (text.length === 0) {
          if (state === 'transcribing') setState('listening');
          return;
        }
        // Hands-free: the server was told not to answer by itself.
        if (modeRequiresAddress(mode)) requestResponse();
        if (state === 'transcribing') setState('thinking');
        return;
      }
      case 'conversation.item.input_audio_transcription.failed':
        userWords.delete(ev.item_id ?? '');
        reportUser(ev.item_id ?? '', '', true);
        fail(
          undefined,
          `OpenAI Realtime could not transcribe what was said: ${ev.error?.message ?? 'unknown'}`,
        );
        if (state === 'transcribing') setState('listening');
        return;
      case 'response.created':
        responseInFlight = true;
        unconfirmed = undefined;
        if (state !== 'speaking') setState('thinking');
        return;
      case 'output_audio_buffer.started':
        speaking = true;
        cb.onTtsStart();
        cb.onReplyAudio?.(0);
        setState('speaking');
        return;
      case 'output_audio_buffer.stopped':
      case 'output_audio_buffer.cleared':
        speakingEnded(false);
        sendNextResponse();
        return;
      case 'response.output_audio_transcript.delta': {
        const id = ev.item_id ?? '';
        const text = (replyWords.get(id) ?? '') + (ev.delta ?? '');
        replyWords.set(id, text);
        replyItemId = id;
        reportReply(id, text, false);
        return;
      }
      case 'response.output_audio_transcript.done': {
        const id = ev.item_id ?? '';
        if (replyWords.has(id)) {
          reportReply(id, ev.transcript ?? replyWords.get(id) ?? '', true);
          replyWords.delete(id);
        }
        return;
      }
      case 'response.function_call_arguments.done':
        if (ev.call_id && ev.name) {
          send({
            type: 'audio.direct_tool_call',
            sessionId,
            callId: ev.call_id,
            name: ev.name,
            arguments: ev.arguments ?? '{}',
          });
        }
        return;
      case 'response.done': {
        responseInFlight = false;
        unconfirmed = undefined;
        const r = ev.response ?? {};
        if (r.usage) send({ type: 'audio.direct_usage', sessionId, usage: r.usage });
        if (r.status === 'failed') {
          const d = r.status_details?.error;
          fail(
            d?.code,
            `OpenAI Realtime reply failed: ${d?.message ?? r.status_details?.reason ?? 'no detail'}`,
          );
        } else if (r.status === 'incomplete') {
          fail(
            undefined,
            `OpenAI Realtime reply cut short: ${r.status_details?.reason ?? 'no detail'}`,
          );
        }
        // The voice is still being heard until the audio buffer says it has stopped.
        if (!speaking && state !== 'transcribing') setState('listening');
        sendNextResponse();
        return;
      }
      default:
        return;
    }
  };

  dc.onmessage = (m: MessageEvent): void => {
    let ev: ServerEvent;
    try {
      ev = JSON.parse(String(m.data)) as ServerEvent;
    } catch (err) {
      fail(undefined, `unparseable event from OpenAI Realtime: ${(err as Error).message}`);
      return;
    }
    onEvent(ev);
  };

  let opened = false;
  const open = new Promise<void>((resolve, reject) => {
    dc.onopen = (): void => {
      opened = true;
      resolve();
    };
    dc.onerror = (): void => reject(new Error('the OpenAI data channel failed'));
    pc.onconnectionstatechange = (): void => {
      if (closed || pc.connectionState !== 'failed') return;
      const message = 'the connection to OpenAI failed';
      // Before the channel opens, opening the call fails with it; after, the call has dropped.
      if (opened) cb.onError(message);
      else reject(new Error(message));
    };
  });
  // A channel that never opens is a failed call, said as soon as the connection says so.
  open.catch(() => {});

  // A call that cannot open is reported to the host, which judges it as it does a
  // provider it holds itself (out of credits is named and remembered) and ends the call.
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const res = await (opts.fetchImpl ?? fetch)(CALLS_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${secret.clientSecret}`,
        'content-type': 'application/sdp',
      },
      body: offer.sdp ?? '',
    });
    if (!res.ok) {
      const body = await res.text();
      let code: string | undefined;
      let message = body.slice(0, 300);
      try {
        const e = (JSON.parse(body) as { error?: { code?: string; message?: string } }).error;
        code = e?.code;
        message = e?.message ?? message;
      } catch {
        /* not JSON: the text stands */
      }
      fail(code, `OpenAI refused the call (${res.status}): ${message}`);
      pc.close();
      return null;
    }
    await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
    await open;
  } catch (err) {
    fail(undefined, `the call could not open with OpenAI: ${(err as Error).message}`);
    pc.close();
    return null;
  }
  setState('listening');

  // --- the host's side of it --------------------------------------------------
  let videoItem: string | undefined;
  let videoSeq = 0;
  const dropVideo = (): void => {
    if (videoItem === undefined) return;
    sendEvent({ type: 'conversation.item.delete', item_id: videoItem });
    videoItem = undefined;
  };

  return {
    onHostFrame(frame): void {
      if (frame.type === 'audio.direct_tool_result') {
        sendEvent({
          type: 'conversation.item.create',
          item: { type: 'function_call_output', call_id: frame.callId, output: frame.output },
        });
        requestResponse();
        return;
      }
      if (frame.verbatim) {
        requestResponse({
          type: 'response.create',
          response: {
            conversation: 'none',
            instructions: `Say exactly the following out loud, verbatim, and nothing else: ${frame.text}`,
          },
        });
        return;
      }
      sendEvent({
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: frame.text }],
        },
      });
      requestResponse();
    },
    setMode(next): void {
      if (mode === next) return;
      mode = next;
      sendEvent({
        type: 'session.update',
        session: {
          type: 'realtime',
          audio: {
            input: {
              turn_detection: {
                type: 'server_vad',
                create_response: !modeRequiresAddress(next),
                interrupt_response: !modeRequiresAddress(next),
              },
            },
          },
        },
      });
    },
    // One camera or screen frame, added to the conversation as a picture. Only the
    // latest is kept, so the picture the model is billed for each turn is one frame.
    onVideoFrame(frame): void {
      videoSeq += 1;
      const id = `video_frame_${videoSeq}`;
      sendEvent({
        type: 'conversation.item.create',
        item: {
          id,
          type: 'message',
          role: 'user',
          content: [
            { type: 'input_image', image_url: `data:${frame.mimeType};base64,${frame.data}` },
          ],
        },
      });
      dropVideo();
      videoItem = id;
    },
    onVideoState(on): void {
      if (!on) dropVideo();
    },
    close(): void {
      if (closed) return;
      closed = true;
      audio.srcObject = null;
      audio.pause();
      try {
        dc.close();
      } catch {
        /* already closed */
      }
      pc.close();
    },
  };
}
