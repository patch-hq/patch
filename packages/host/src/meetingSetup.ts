// Meeting mode (meeting.ts). Local Whisper unless the account's meeting engine
// setting (Settings → Dictation) picks a paid one: a meeting is hours of audio,
// so a paid STT backend is never picked just because a key exists. A hosted
// engine is chosen explicitly, never as a fallback: a missing key or a failed
// request fails the clip, and its usage goes on the voice ledger.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { WireEvent } from '@patch/wire';
import type { SdkBackend } from './sdkBackend.js';
import type { RunOnAccountWithCredit } from './accountFailover.js';
import { ElevenLabsScribeBackend, ScribeVoiceMap } from './audio/elevenlabs-stt.js';
import {
  AssemblyAiMeetingBackend,
  DeepgramMeetingBackend,
  type DiarisedClipEngine,
} from './audio/meeting-stt.js';
import { costCall } from './audio/voiceCost.js';
import { DEFAULT_VAD_CONFIG, type Vad } from './audio/vad.js';
import type { createVoiceLedger } from './audio/voiceLedger.js';
import {
  LocalWhisperBackend,
  UnconfiguredWhisperBackend,
  type WhisperBackend,
} from './audio/whisper.js';
import type { DictationTranscribers } from './audio/hosted-stt.js';
import { keyMissingGap, refusalMessage } from '@patch/wire/audio';
import type { Daemon } from './chatRunner.js';
import type { ComponentManager } from './components.js';
import type { HostLifecycle } from './hostLifecycle.js';
import type { HostSettings } from './hostSettings.js';
import { MeetingManager, MeetingNotice } from './meeting.js';
import {
  makeMeetingAnalyser,
  makeMeetingCorrector,
  makeMeetingResearcher,
  makeMeetingWriteup,
} from './meetingGen.js';
import { clipHasSpeech } from './meetingSpeechGate.js';
import type { ProviderKeyStore } from './providerKeys.js';

export interface MeetingSetupDeps {
  patchHome: string;
  /** The working folder meeting analysis runs in. */
  hostCwd: string;
  settings: Pick<
    HostSettings,
    'voiceConfig' | 'meetingModels' | 'meetingResearchSeconds' | 'meetingPrompts'
  >;
  components: Pick<ComponentManager, 'describe' | 'install'>;
  providerKeys: Pick<ProviderKeyStore, 'get' | 'has'>;
  voiceLedger: ReturnType<typeof createVoiceLedger>;
  sdkBackend: SdkBackend;
  runOnAccountWithCredit: RunOnAccountWithCredit;
  /** The speech stack is built after the Daemon; these are read per clip. */
  whisper: () => WhisperBackend | undefined;
  dictationTranscribers: () => DictationTranscribers | undefined;
  makeVad: () => Vad;
  daemon: Pick<Daemon, 'chatState' | 'spawner' | 'lifecycle'>;
  emit: (event: WireEvent) => void;
  logger: Logger;
  lifecycle: HostLifecycle;
}

export function createMeetings(deps: MeetingSetupDeps): MeetingManager {
  const { patchHome, settings, components, providerKeys, voiceLedger } = deps;
  const { sdkBackend, runOnAccountWithCredit, daemon, emit, logger } = deps;
  // Starts (or re-tries, at most once a minute after a failure) the Whisper
  // component download and returns the notice a meeting clip shows meanwhile.
  let lastSpeechModelTry = 0;
  const preparingSpeechModel = (): MeetingNotice => {
    const c = components.describe().find((x) => x.id === 'whisper');
    if (c?.state === 'downloading') {
      return new MeetingNotice(
        `Setting up speech recognition on this machine (${Math.round((c.progress ?? 0) * 100)}%). Transcription starts when it is ready.`,
      );
    }
    if (c?.state === 'failed' && Date.now() - lastSpeechModelTry < 60_000) {
      return new MeetingNotice(
        `Speech recognition could not be set up on this machine: ${c.error ?? 'unknown error'}. Retrying shortly.`,
      );
    }
    lastSpeechModelTry = Date.now();
    components.install('whisper');
    return new MeetingNotice(
      'Setting up speech recognition on this machine. Transcription starts when it is ready.',
    );
  };
  const scribeVoiceMaps = new Map<string, ScribeVoiceMap>();
  // One Vad for the meeting gate, built lazily from the audio stack's factory
  // (`makeVad`, defined once the audio server starts). Clips run one at a time.
  let gateVad: Vad | undefined;
  const meetingVad = (): Vad => (gateVad ??= deps.makeVad());
  const deepgramMeeting = new DeepgramMeetingBackend({
    logger: logger.child({ component: 'meeting-stt' }),
    apiKey: () => providerKeys.get('deepgram'),
  });
  const assemblyaiMeeting = new AssemblyAiMeetingBackend({
    logger: logger.child({ component: 'meeting-stt' }),
    apiKey: () => providerKeys.get('assemblyai'),
  });
  const meetings = new MeetingManager({
    dir: join(patchHome, 'meetings'),
    // Drop call clips with no speech before they reach the STT engine.
    hasSpeech: async (wav) => clipHasSpeech(wav, meetingVad(), DEFAULT_VAD_CONFIG.startTh),
    transcribe: async (wav) => {
      const dictation = deps.dictationTranscribers();
      if (!dictation) throw new Error('host audio stack not ready — whisper unavailable');
      // A meeting needs no setup: on a machine with no speech model and no
      // engine chosen, the first clip fetches the model. Until it lands each
      // clip says so (it is not transcribed — never a made-up transcript).
      if (
        deps.whisper() instanceof UnconfiguredWhisperBackend &&
        settings.voiceConfig.speechToText === 'whisper'
      ) {
        throw preparingSpeechModel();
      }
      return dictation.local.transcribeClip(wav, 'wav');
    },
    // Who transcribes a meeting is the account's `voiceConfig.meeting` setting,
    // read per clip. `local` separates voices with the local sidecar's speaker
    // model when DIARISE_MODEL_PATH is set; a hosted engine (ElevenLabs, Deepgram,
    // AssemblyAI) does its own diarisation. Chosen explicitly, never as a
    // fallback: a missing key or a failed request fails the clip. Usage goes on
    // the voice ledger.
    transcribeVoicesFor: (chosen) => {
      const engine = chosen ?? settings.voiceConfig.meeting;
      if (engine === 'local') {
        if (!process.env['DIARISE_MODEL_PATH']) return undefined;
        return async (session: string, wav: Buffer) => {
          const local = deps.whisper();
          if (!(local instanceof LocalWhisperBackend))
            throw new Error('DIARISE_MODEL_PATH is set but the speech engine is not local');
          return local.transcribeVoices(session, wav);
        };
      }
      return async (session: string, wav: Buffer) => {
        const scribe = deps.dictationTranscribers()?.elevenlabs;
        const hosted: DiarisedClipEngine | undefined =
          engine === 'elevenlabs'
            ? scribe instanceof ElevenLabsScribeBackend
              ? scribe
              : undefined
            : engine === 'deepgram'
              ? providerKeys.has('deepgram')
                ? deepgramMeeting
                : undefined
              : providerKeys.has('assemblyai')
                ? assemblyaiMeeting
                : undefined;
        if (!hosted) {
          throw new Error(refusalMessage(keyMissingGap({ feature: 'meeting', engine }, engine)));
        }
        const startedAt = Date.now();
        const runs = await hosted.transcribeDiarised(wav);
        const audioSeconds = Math.max(0, wav.length - 44) / 32000;
        const sep = session.lastIndexOf(':');
        voiceLedger.record(
          costCall({
            sessionId: `meeting-stt-${startedAt}`,
            chatId: session.slice(0, sep),
            surfaceKind: 'meeting',
            startedAt,
            endedAt: Date.now(),
            engine: {
              backend: 'local',
              model: hosted.costModel,
              tokens: null,
              stt: { requests: 1, audioSeconds, billedSeconds: audioSeconds },
            },
            handoffs: 0,
          }),
        );
        let map = scribeVoiceMaps.get(session);
        if (!map) scribeVoiceMaps.set(session, (map = new ScribeVoiceMap()));
        return map.assign(runs);
      };
    },
    ...(process.env['VOICEPRINT_PATH']
      ? { hasVoiceprint: () => existsSync(process.env['VOICEPRINT_PATH'] as string) }
      : {}),
    analyse: makeMeetingAnalyser({
      sdkBackend,
      runOnAccountWithCredit,
      cwd: deps.hostCwd,
      model: () => settings.meetingModels.analysis,
      onDropped: (chatId, msg) => logger.warn({ chatId }, `meeting: ${msg}`),
    }),
    correct: makeMeetingCorrector({
      sdkBackend,
      runOnAccountWithCredit,
      cwd: deps.hostCwd,
      model: () => settings.meetingModels.cleanup,
    }),
    writeup: makeMeetingWriteup({
      sdkBackend,
      runOnAccountWithCredit,
      cwd: deps.hostCwd,
      model: () => settings.meetingModels.analysis,
    }),
    research: makeMeetingResearcher({
      sdkBackend,
      runOnAccountWithCredit,
      cwd: deps.hostCwd,
      model: () => settings.meetingModels.research,
    }),
    researchSeconds: () => settings.meetingResearchSeconds,
    // Optional user glossary: <patchHome>/meetings/glossary.txt, one term per line.
    glossary: () => {
      const f = join(patchHome, 'meetings', 'glossary.txt');
      if (!existsSync(f)) return [];
      return readFileSync(f, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l !== '' && !l.startsWith('#'));
    },
    prompts: () => settings.meetingPrompts,
    emit,
    startChat: async (parentChatId, message) => {
      const parent = daemon.chatState.get(parentChatId);
      if (!parent) throw new Error(`meeting chat ${parentChatId} is not on this host`);
      return daemon.spawner.spawn({
        folder: parent.folder,
        prompt: message,
        ...(parent.model !== undefined ? { model: parent.model } : {}),
        permissionMode: parent.permissionMode,
      });
    },
    nameChat: (chatId, title) => daemon.lifecycle.setName(chatId, title),
    logger: logger.child({ component: 'meeting' }),
  });
  deps.lifecycle.own('meetings', 'work', () => meetings.dispose());
  return meetings;
}
