import type { Logger } from 'pino';
import type { SpeakerGate } from './deviceVoice.js';
import { FollowUpWindow } from './follow-up.js';
import { HandsFreeGate } from './hands-free-gate.js';
import { VoiceComponentMissingError } from '../voiceComponent.js';
import type { AudioServerOptions } from './serverOptions.js';
import type { SessionInit } from './session.js';
import type { SessionIo } from './sessionIo.js';
import type { HandsFree, SessionTable } from './sessionTable.js';
import type { WhisperBackend } from './whisper.js';

export type HandsFreeDeps = Pick<
  AudioServerOptions,
  'makeVad' | 'makeTimeline' | 'loadTurnDetector'
> & { transcriber: () => WhisperBackend };

/**
 * spec/07 § Session modes — the one hands-free gate, for every provider engine:
 * an utterance the VAD cuts is transcribed here, and only an addressed one is
 * handed to the engine as a user turn; the rest is reported as heard-but-not-sent.
 */
export function makeHandsFree(
  deps: HandsFreeDeps,
  init: SessionInit,
  io: SessionIo,
  table: SessionTable,
  log: Logger,
  onFatal: (message: string) => void,
  gate: SpeakerGate,
): HandsFree {
  const sessionId = init.sessionId;
  const followUp = new FollowUpWindow({
    ms: (init.followUpSeconds ?? 0) * 1000,
    send: (seconds) => io.sendAudio({ type: 'audio.follow_up', sessionId, seconds }),
  });
  const fail = (code: 'whisper_unavailable' | 'voice_component_missing', message: string): void =>
    io.sendAudio({ type: 'audio.error', code, message, sessionId });

  const make = (): HandsFreeGate | null => {
    const live = (): ReturnType<SessionTable['call']> => table.call(sessionId);
    try {
      const vad = deps.makeVad();
      const load = deps.loadTurnDetector;
      if (load === undefined)
        throw new Error('this host has no Smart Turn to end an utterance with');
      if (!deps.makeTimeline) throw new Error('audio server: hosted voice needs makeTimeline');
      const timeline = deps.makeTimeline(init, () => gate.stamp());
      return new HandsFreeGate({
        vad,
        transcriber: deps.transcriber(),
        turnDetector: load,
        turnComplete: () => init.turnComplete,
        vadThreshold: () => init.vadThreshold,
        minSpeechMs: () => init.minSpeechMs,
        addressWord: () => init.addressWord,
        followUp,
        isSpeaking: () => live()?.session.getState() === 'speaking',
        interrupt: () => live()?.session.interruptReply(),
        hearing: (on) => {
          // Back to listening only when the engine is itself listening: its own state wins otherwise.
          if (!on && live()?.session.getState() !== 'listening') return;
          io.sendAudio({
            type: 'audio.state',
            sessionId,
            state: on ? 'transcribing' : 'listening',
          });
        },
        addressed: (text) => {
          const entry = live();
          if (entry === undefined) return;
          const chatId = entry.session.getCurrentChatId();
          const turn = timeline.beginTurn(chatId, 'user');
          turn.set(text);
          turn.finish();
          io.sendAudio({ type: 'audio.transcript_final', sessionId, text });
          // A spoken yes / no answers a waiting permission.
          if (entry.session.answerPermission(text)) {
            io.sendAudio({ type: 'audio.state', sessionId, state: 'listening' });
            return;
          }
          entry.session.injectTranscript(text).catch((err: Error) => {
            log.warn({ err: err.message }, 'audio: hands-free turn could not be handed on');
          });
        },
        unaddressed: (text) =>
          io.sendAudio({ type: 'audio.transcript_final', sessionId, text, addressed: false }),
        onError: (err) => {
          log.error({ err: err.message }, 'audio: hands-free could not transcribe an utterance');
          fail('whisper_unavailable', `hands-free could not check what you said: ${err.message}`);
        },
      });
    } catch (err) {
      const message = (err as Error).message;
      if (err instanceof VoiceComponentMissingError) {
        fail('voice_component_missing', message);
        onFatal(message);
      } else {
        log.error({ err: message }, 'audio: hands-free could not start');
        fail('whisper_unavailable', `hands-free could not start: ${message}`);
      }
      return null;
    }
  };
  return { make, followUp };
}
