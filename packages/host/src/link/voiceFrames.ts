import { handleFluxAudio, handleFluxClose, handleFluxOpen } from '../audio/direct-flux.js';
import { rows } from './router.js';
import { handleVoiceprintRequest } from '../voiceprints.js';
import { handleTtsRequest } from '../ttsClip.js';
import { ProviderKeyStore } from '../providerKeys.js';
import type { AudioServerHandle } from '../audio/server.js';
import {
  cancelDirectSpeak,
  handleDirectSpeak,
  handleDirectTranscribe,
} from '../audio/direct-speech.js';
import type { HostTtsEngine } from '@patch/wire/direct-call';
import { costDirectCall } from '../audio/voiceCost.js';
import type { CallRegistry } from '../calls/callRegistry.js';
import { CatalogProvider, dictationEngineFor, type DictationEngine } from '@patch/wire/audio';
import type { CallTakeResponseEvent, PatchCallActionResponseEvent } from '@patch/wire';
import { runCallAction } from '../calls/callAction.js';
import { handleVoiceNoteTranscribe, handleTurnCheck } from './voiceRequests.js';

import type { Logger } from 'pino';
import type { HostSettings } from '../hostSettings.js';
import type { VoiceHost } from '../speech/voiceHost.js';
import type { FrameTables } from './router.js';
import type { ChatVoice } from '../audio/chatVoice.js';

// The voice frames: cloud speech, direct calls, dictation, turn checks, voiceprints, TTS, ending a call, catalog refresh.

export interface VoiceFramesDeps {
  hostId: string;
  logger: Logger;
  settings: HostSettings;
  providerKeys: ProviderKeyStore;
  voice: Pick<
    VoiceHost,
    | 'speech'
    | 'ready'
    | 'catalog'
    | 'speechPrices'
    | 'speakerId'
    | 'recentVoices'
    | 'loadTurnDetector'
  >;
  chatVoice: Pick<
    ChatVoice,
    'directCallStarted' | 'directCallEnded' | 'endCall' | 'takeCall' | 'releaseCall'
  >;
  audioServer: () => AudioServerHandle | undefined;
  calls: Pick<
    CallRegistry,
    | 'command'
    | 'surfaceGone'
    | 'directLive'
    | 'directReading'
    | 'directCallOn'
    | 'snapshot'
    | 'ring'
  >;
}

export function createVoiceFrames(d: VoiceFramesDeps) {
  const { logger, settings, providerKeys, voice, chatVoice } = d;
  const selfHostId = d.hostId;
  const { speakerId, recentVoices } = voice;
  /** Chats a device is on a direct call to, from `patch.voice.direct_call_start` / `_end`. */
  const directCallChats = new Map<string, number>();
  const frames: FrameTables = {
    open: {
      'patch.voiceprint.request': (event, sender) =>
        void handleVoiceprintRequest(event, sender, logger, selfHostId, {
          speakerId,
          recent: recentVoices,
        }),
      'patch.tts.request': (event, sender) =>
        void handleTtsRequest(event, voice.ready().tts.router, sender, logger, selfHostId),
      ...rows(
        ['patch.voice.direct_transcribe_request', 'patch.voice.direct_speak_request'],
        (event, sender) => {
          // A device's cloud speech, on the account's key.
          const deps = {
            key: (p: 'groq' | 'elevenlabs' | 'openai' | 'deepgram' | 'deepinfra') =>
              providerKeys.source(p),
            ttsBackend: (engine: HostTtsEngine | 'deepinfra') => voice.ready().tts.backends[engine],
            prices: voice.speechPrices,
            noSpeechThreshold: () => settings.sttNoSpeechThreshold,
            logprobThreshold: () => settings.sttLogprobThreshold,
            callOn: (chatId: string) => d.calls.directCallOn(chatId),
            logger,
          };
          if (event.type === 'patch.voice.direct_transcribe_request') {
            void handleDirectTranscribe(event, deps, sender);
          } else {
            void handleDirectSpeak(event, deps, sender);
          }
        },
      ),
      'patch.voice.direct_speak_cancel': (event) => cancelDirectSpeak(event.requestId),
      'patch.voice.direct_flux_open': (event, sender) =>
        void handleFluxOpen(
          event,
          {
            key: () => providerKeys.source('deepgram'),
            callOn: (chatId: string) => d.calls.directCallOn(chatId),
            logger,
          },
          sender,
        ),
      'patch.voice.direct_flux_audio': (event, sender) =>
        handleFluxAudio(event, { logger }, sender),
      'patch.voice.direct_flux_close': (event) => handleFluxClose(event),
      'patch.voice.direct_call_start': (event) => {
        // A direct call opened on its device; a device telling again of a line the host marked lost is no new call.
        if (event.callId !== undefined && !d.calls.directLive(event.callId)) return;
        // A call with a record is found by it, which follows the call to another chat.
        if (event.callId === undefined) {
          directCallChats.set(event.chatId, (directCallChats.get(event.chatId) ?? 0) + 1);
        }
        logger.info({ callId: event.callId, chatId: event.chatId }, 'direct call: started');
        chatVoice.directCallStarted({
          chatId: event.chatId,
          ...(event.callId !== undefined ? { callId: event.callId } : {}),
        });
      },
      'patch.voice.direct_call_timing': (event) => {
        for (const { at, line } of event.lines) {
          logger.info(
            { chatId: event.chatId, callId: event.callId, surfaceKind: event.surfaceKind, at },
            `direct call timing: ${line}`,
          );
        }
      },
      'patch.voice.direct_call_reading': (event) =>
        d.calls.directReading(event.callId, event.surfaceId, event.chatId, {
          seq: event.seq,
          offset: event.offset,
        }),
      'patch.voice.direct_call_end': (event) => {
        // Prices what the call's cloud engines were sent and leaves its line in the chat.
        logger.info(
          {
            callId: event.callId,
            chatId: event.chatId,
            surfaceKind: event.surfaceKind,
            seconds: Math.round((event.endedAt - event.startedAt) / 1000),
          },
          'direct call: ended',
        );
        const open = (directCallChats.get(event.chatId) ?? 0) - 1;
        if (open > 0) directCallChats.set(event.chatId, open);
        else directCallChats.delete(event.chatId);
        chatVoice.directCallEnded(
          costDirectCall({
            sessionId: event.callId,
            chatId: event.chatId,
            surfaceKind: event.surfaceKind,
            startedAt: event.startedAt,
            endedAt: event.endedAt,
            usage: event.usage,
            prices: voice.speechPrices,
          }),
          event.callId,
        );
      },
      'patch.voice.turn_check_request': (event, sender) =>
        void handleTurnCheck(event, voice.loadTurnDetector, sender, logger),
      'patch.voice_note.transcribe_request': (event, sender) => {
        // Transcribes the uploaded clip; a request before the audio stack is up is reported.
        let engine: DictationEngine;
        try {
          engine = dictationEngineFor(settings.voiceConfig.dictation, event.surfaceKind, {
            surfaceId: event.surfaceId,
            deviceDictation: settings.deviceDictation,
          });
        } catch (err) {
          sender({
            type: 'patch.voice_note.transcribe_response',
            requestId: event.requestId,
            ok: false,
            error: { code: 'internal', message: (err as Error).message },
          });
          return;
        }
        void handleVoiceNoteTranscribe(
          event,
          voice.speech()?.stt.dictation(),
          engine,
          sender,
          logger,
        );
      },
      'call.command': (event) => d.calls.command(event),
      'call.take': (event, sender) => {
        const answer = (outcome: Pick<CallTakeResponseEvent, 'ok' | 'record' | 'error'>): void =>
          sender({ type: 'call.take.response', requestId: event.requestId, ...outcome });
        chatVoice.takeCall(event).then(
          (record) => answer({ ok: true, record }),
          (err: Error) => {
            logger.error(
              { err: err.message, callId: event.record.callId, chatId: event.chatId },
              'calls: could not take the call',
            );
            answer({ ok: false, error: { code: 'refused', message: err.message } });
          },
        );
      },
      'call.release': (event) => chatVoice.releaseCall(event.callId, event.toName, event.abandoned),
      'patch.call_action': (event, sender) => {
        const answer = (
          outcome: Pick<PatchCallActionResponseEvent, 'ok' | 'outcome' | 'error'>,
        ): void =>
          sender({ type: 'patch.call_action.response', requestId: event.requestId, ...outcome });
        runCallAction(event, { chatVoice, audioServer: d.audioServer }).then(
          (outcome) => answer({ ok: true, outcome }),
          (err: Error) => answer({ ok: false, error: { code: 'refused', message: err.message } }),
        );
      },
      'chat.call_request': (event) => d.calls.ring(event),
      'call.surface_gone': (event) => d.calls.surfaceGone(event.surfaceId),
      'patch.diag.voice_inject': (event) =>
        d.audioServer()?.injectUtterance(event.surfaceId, event.text),
    },
    hostScoped: {
      'host.voice_catalog_refresh': (event) => {
        // A provider a newer server knows and this host does not: nothing here can list it.
        if (!CatalogProvider.isKnown(event.provider)) {
          logger.warn(
            { provider: event.provider },
            'voice catalog: refresh asked for a provider this host does not know; it is older than the server',
          );
          return;
        }
        void voice.catalog.refresh(event.provider);
      },
    },
  };
  /**
   * A direct call is open on the chat, so its device reads the chat's replies:
   * one its record holds (kept across a host restart, a line marked lost
   * included: the device carries on reading), or one an older build reported
   * with no record.
   */
  const onDirectCall = (chatId: string): boolean =>
    directCallChats.has(chatId) ||
    d.calls
      .snapshot()
      .some(
        (r) =>
          r.kind === 'direct' &&
          r.chatId === chatId &&
          (r.state === 'connecting' || r.state === 'live' || r.state === 'lost'),
      );
  return { frames, onDirectCall };
}
