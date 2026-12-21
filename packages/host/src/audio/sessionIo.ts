import type { WebSocket } from 'ws';
import type { Logger } from 'pino';
import { encodeAudio, onCallOf, type AudioEvent } from '@patch/wire/audio';
import { DeviceAudioSink } from './deviceAudioSink.js';
import { CallClips } from './callClips.js';
import type { CallRegistry } from '../calls/callRegistry.js';
import type { ProviderLimits } from './providerLimits.js';

export function sendEvent(log: Logger, ws: WebSocket, ev: AudioEvent): void {
  try {
    ws.send(encodeAudio(ev));
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'audio: send failed');
  }
}

/**
 * Everything one session sends, through the connection it is on now: a held
 * call's session outlives its connection and is put on the next one, so
 * `link.socket` is swapped rather than the session rebuilt.
 */
export interface SessionIo {
  link: { socket: WebSocket };
  clips: CallClips;
  /** A voice device's reply audio, paced to its buffer (spec/16 § Audio WSS). */
  deviceSink: DeviceAudioSink | null;
  /** The sentence an error that ends the call carried: the call's chat line says it. */
  failure?: string;
  sendAudio(ev: AudioEvent): void;
  /** 48 kHz reply audio from the session's own TTS. */
  sendNative(pcm48: Int16Array): void;
  /** 24 kHz reply audio from a hosted engine. */
  sendHosted(pcm24: Int16Array): void;
}

export interface SessionIoArgs {
  sessionId: string;
  chatId: string;
  callId: string | undefined;
  device: boolean;
}

export function openIo(
  deps: { log: Logger; calls: CallRegistry; providerLimits?: ProviderLimits },
  ws: WebSocket,
  { sessionId, chatId, callId, device }: SessionIoArgs,
): SessionIo {
  const link = { socket: ws };
  const raw = (pcm: Int16Array): void =>
    link.socket.send(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), { binary: true });
  const deviceSink = device ? new DeviceAudioSink({ sendBinary: raw }) : null;
  const clips = new CallClips(raw);
  const io: SessionIo = {
    link,
    clips,
    deviceSink,
    sendNative: (pcm) => (deviceSink ? deviceSink.push48(pcm) : raw(pcm)),
    sendHosted: (pcm) => (deviceSink ? deviceSink.push24(pcm) : raw(pcm)),
    sendAudio(ev) {
      clips.observe(ev);
      if (ev.type === 'audio.error' && onCallOf(ev.code) === 'ends') {
        io.failure = ev.message;
        // An out-of-credits refusal is remembered for every session, whichever found it.
        if (ev.code === 'voice_provider_limit' && ev.provider !== undefined) {
          deps.providerLimits?.record(
            {
              provider: ev.provider,
              ...(ev.resetsAt !== undefined ? { resetsAt: ev.resetsAt } : {}),
            },
            chatId,
          );
        }
      }
      // Paced device audio and the events describing it travel in order, and a barge-in drops what waits.
      if (deviceSink !== null) {
        if (ev.type === 'audio.tts_chunk' || ev.type === 'audio.tts_end') {
          deviceSink.event(() => sendEvent(deps.log, link.socket, ev));
          return;
        }
        if (ev.type === 'audio.barge_in') deviceSink.flush();
      }
      if (ev.type === 'audio.state' && ev.state !== 'connecting' && callId !== undefined) {
        deps.calls.live(callId, sessionId);
      }
      sendEvent(deps.log, link.socket, ev);
    },
  };
  return io;
}
