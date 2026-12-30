// Voice: calls, dictation and meetings.

import { DICTATION_PAUSE_CHOICES, PAUSE_WHEN_QUIET_CHOICES } from '../../events.js';
import { CALL_ROW, HANDS_FREE_FOLLOW_UP_CHOICES, MeetingEngine } from '../../audio.js';
import { CALL_SOUND_VOLUME_SLIDER } from '../../call-sound-volume.js';
import { DEFAULT_FLUX_EOT_THRESHOLD, DEFAULT_FLUX_EOT_TIMEOUT_MS } from '../../flux.js';
import { MEETING_ENGINE_LABEL } from '../../providerPickers.js';
import {
  DEFAULT_END_BAND,
  DEFAULT_INTERRUPT_MIN_SPEECH_MS,
  DEFAULT_LOGPROB_THRESHOLD,
  DEFAULT_MIN_SPEECH_MS,
  DEFAULT_NO_SPEECH_THRESHOLD,
  DEFAULT_PAUSE_MS,
  DEFAULT_TURN_END_QUIET_MS,
  DEFAULT_VAD_THRESHOLD,
} from '../../silero-vad.js';
import { TURN_COMPLETE } from '../../smart-turn.js';
import { TTS_BACKEND_LABEL, TtsBackendId } from '../../tts.js';
import { VIDEO_SHARPNESS, VideoSharpness } from '../../voiceVideo.js';
import { choice, custom, local, model, number, prompt, text, toggle } from '../define.js';
import { offOrCount } from '../choices.js';

const webAndDesktop = ['web'] as const;
const desktopOnly = ['desktop'] as const;
const phoneOnly = ['phone'] as const;

const direct = (s: { callMode: string }): boolean => s.callMode === 'direct';
const proxy = (s: { callMode: string }): boolean => s.callMode === 'proxy';
const flux = (s: {
  callMode: string;
  directCall?: { stt: { engine: string } } | undefined;
}): boolean => direct(s) && s.directCall?.stt.engine === 'deepgram-flux';
const notFlux = (s: Parameters<typeof flux>[0]): boolean => direct(s) && !flux(s);

export const VOICE_ENTRIES = {
  'call-mode': choice({
    path: 'callMode',
    label: 'Call with',
    options: [
      { value: 'direct', label: 'Chat’s agent' },
      { value: 'proxy', label: 'Voice agent' },
    ],
  }),
  'voice-agent': custom({
    label: 'Voice agent',
    when: proxy,
    rows: (s) =>
      s.voiceAgent.provider === 'local'
        ? [CALL_ROW.speechToText, CALL_ROW.thinkingModel, CALL_ROW.textToSpeech, CALL_ROW.voice]
        : [CALL_ROW.model, CALL_ROW.voice, 'How it sounds'],
  }),
  'voice-start-messages': number({
    path: 'voiceStartMessages',
    label: 'Messages the voice starts with',
    unit: 'messages',
    when: proxy,
  }),
  'direct-call-setup': custom({
    label: 'Direct call',
    when: direct,
    rows: [CALL_ROW.speechToText, CALL_ROW.textToSpeech, CALL_ROW.voice],
  }),
  'prompt:voice.direct-call-reply': prompt({
    promptId: 'voice.direct-call-reply',
    title: 'How the agent answers on a call',
    when: direct,
  }),
  'manager-address-word': text({ path: 'addressWord', label: 'Address word' }),
  'hands-free-follow-up': choice({
    path: 'handsFreeFollowUpSeconds',
    label: 'Hands-free follow-up',
    options: HANDS_FREE_FOLLOW_UP_CHOICES.map((value) => ({
      value,
      label: offOrCount('s')(value),
    })),
  }),
  'pause-when-quiet': choice({
    path: 'pauseWhenQuietMinutes',
    label: 'Pause when quiet for',
    options: PAUSE_WHEN_QUIET_CHOICES.map((value) => ({ value, label: offOrCount('min')(value) })),
  }),
  'call-sound-volume': custom({ label: CALL_SOUND_VOLUME_SLIDER.label }),

  'direct-vad-threshold': number({
    path: 'directCallVadThreshold',
    label: 'Speech sensitivity threshold',
    hint: 'Higher ignores more background noise but may miss quiet speech.',
    step: 0.05,
    default: DEFAULT_VAD_THRESHOLD,
    when: direct,
  }),
  'direct-vad-min-speech': number({
    path: 'directCallMinSpeechMs',
    label: 'Shortest speech that counts',
    unit: 'ms',
    default: DEFAULT_MIN_SPEECH_MS,
    when: direct,
  }),
  'direct-turn-complete': number({
    path: 'directCallTurnComplete',
    label: 'Finished-speaking threshold',
    hint: "Smart Turn's confidence that you have finished before what you said is sent. Higher waits longer.",
    step: 0.01,
    default: TURN_COMPLETE,
    when: direct,
  }),
  'stt-no-speech': number({
    path: 'sttNoSpeechThreshold',
    label: 'No-speech confidence',
    hint: 'A transcribed segment the speech model itself rates this likely to be silence or noise is dropped. Lower drops more.',
    step: 0.05,
    default: DEFAULT_NO_SPEECH_THRESHOLD,
    when: direct,
  }),
  'stt-logprob': number({
    path: 'sttLogprobThreshold',
    label: 'Word confidence',
    hint: 'A transcribed segment whose words the speech model is less sure of than this is dropped. Higher drops more.',
    step: 0.1,
    default: DEFAULT_LOGPROB_THRESHOLD,
    when: direct,
  }),
  'direct-interrupt': number({
    path: 'directCallInterruptMinSpeechMs',
    label: 'Speech needed to interrupt',
    hint: 'How long you must speak over the agent to stop it.',
    unit: 'ms',
    default: DEFAULT_INTERRUPT_MIN_SPEECH_MS,
    when: notFlux,
  }),
  'direct-end-band': number({
    path: 'directCallEndBand',
    label: 'Speech ends below the threshold by',
    hint: 'How far a soft syllable can dip under the speech threshold before it counts as a pause.',
    step: 0.05,
    default: DEFAULT_END_BAND,
    when: notFlux,
  }),
  'direct-pause': number({
    path: 'directCallPauseMs',
    label: 'Pause before checking',
    hint: 'Quiet after you speak before Patch checks whether you have finished.',
    unit: 'ms',
    default: DEFAULT_PAUSE_MS,
    when: notFlux,
  }),
  'direct-turn-end-enabled': toggle({
    path: 'directCallTurnEndQuietEnabled',
    label: 'Wait before replying',
    hint: 'Quiet after which what you said is sent even if you may not be finished. Off, only Smart Turn decides.',
    default: true,
    when: notFlux,
  }),
  'direct-turn-end': number({
    path: 'directCallTurnEndQuietMs',
    label: 'Quiet before replying',
    unit: 'ms',
    default: DEFAULT_TURN_END_QUIET_MS,
    when: (s) => notFlux(s) && s.directCallTurnEndQuietEnabled !== false,
  }),
  'flux-eot-threshold': number({
    path: 'directCallFluxEotThreshold',
    label: 'Flux end-of-turn confidence',
    hint: "How sure Flux must be that you have finished. Higher waits longer. Deepgram's default is 0.7.",
    step: 0.05,
    default: DEFAULT_FLUX_EOT_THRESHOLD,
    when: flux,
  }),
  'flux-eager': custom({ label: 'Flux eager end of turn', when: flux }),
  'flux-eot-timeout': number({
    path: 'directCallFluxEotTimeoutMs',
    label: 'Flux silence limit',
    hint: "Quiet after which Flux ends the turn whatever it thinks. Deepgram's default is 5000.",
    unit: 'ms',
    default: DEFAULT_FLUX_EOT_TIMEOUT_MS,
    when: flux,
  }),

  'video-sharpness': choice({
    path: 'videoSharpness',
    label: 'Video sharpness',
    options: VideoSharpness.options.map((value) => ({
      value,
      label: VIDEO_SHARPNESS[value].label,
    })),
  }),

  'call-cost-warn': number({
    path: 'callCostWarnUsd',
    label: 'Warn when a call costs',
    unit: 'USD',
    min: 0.01,
    step: 0.01,
  }),
  'call-cost-stop': toggle({ path: 'callCostAutoStop', label: 'End a call at a cost' }),
  'call-cost-stop-usd': number({
    path: 'callCostAutoStopUsd',
    label: 'End the call at',
    unit: 'USD',
    min: 0.01,
    step: 0.01,
    when: (s) => s.callCostAutoStop,
  }),

  'voice-devices': custom({ label: 'Voice devices' }),
  'voice-profiles': custom({ label: 'Who is speaking' }),
  'agents-can-call': toggle({ path: 'agentsCanCall', label: 'Agents can call you' }),
  'agent-call-auto-answer': toggle({
    path: 'agentCallAutoAnswer',
    label: 'Answer automatically in hands-free',
    when: (s) => s.agentsCanCall,
  }),
  'call-full-screen-ring': local({ label: 'Full-screen ring', platforms: phoneOnly }),
  'prompt:voice.instructions': prompt({
    promptId: 'voice.instructions',
    title: 'Voice instructions',
  }),
  'prompt:voice.relay.handoff-answer': prompt({
    promptId: 'voice.relay.handoff-answer',
    title: 'Hand-off answer',
  }),
  'prompt:voice.relay.chat-reply': prompt({
    promptId: 'voice.relay.chat-reply',
    title: 'Reply from another chat',
  }),
  'prompt:voice.relay.unprompted': prompt({
    promptId: 'voice.relay.unprompted',
    title: 'Unprompted message',
  }),
  'prompt:voice.relay.failure': prompt({ promptId: 'voice.relay.failure', title: 'Failure' }),
  'prompt:voice.manager.prompt': prompt({
    promptId: 'voice.manager.prompt',
    title: 'Calls to the Manager',
  }),
  'prompt:voice.guest': prompt({ promptId: 'voice.guest', title: 'Guests' }),
  'voice-usage': custom({ label: 'Usage' }),
  'voice-only-app': local({ label: 'Voice-only app', platforms: phoneOnly }),

  'read-aloud-voice': custom({ label: 'Voice' }),
  'read-aloud-rate': local({ label: 'Speed', platforms: phoneOnly }),

  'tts-backend': choice({
    path: 'ttsBackend',
    label: 'Text to speech',
    options: TtsBackendId.options.map((value) => ({ value, label: TTS_BACKEND_LABEL[value] })),
    default: 'kokoro',
  }),
  'tts-voice': custom({ label: 'Voice' }),
  'tts-deepinfra-model': custom({
    label: 'DeepInfra model',
    when: (s) => s.ttsBackend === 'deepinfra',
  }),
  'tts-elevenlabs-model': custom({
    label: 'ElevenLabs model',
    when: (s) => s.ttsBackend === 'elevenlabs',
  }),

  'dictation-engines': custom({ label: 'Dictate with' }),
  'dictation-tidy': custom({ label: 'Tidy up each phrase with' }),
  'dictation-turn-detection-toggle': toggle({
    path: 'dictationTurnDetection',
    label: "Dictation: detect when I've finished",
  }),
  'dictation-pause': choice({
    path: 'dictationPauseSeconds',
    label: 'Send after a pause of',
    hint: (s) =>
      s.dictationTurnDetection ? 'The backstop for a turn the model never calls finished.' : null,
    options: DICTATION_PAUSE_CHOICES.map((c) => ({ value: Number(c), label: `${c} s` })),
  }),
  'dictate-chord': local({ label: 'Dictate', platforms: webAndDesktop }),

  'meeting-engine': choice({
    path: 'voiceConfig.meeting',
    label: 'Transcription',
    options: MeetingEngine.options.map((value) => ({ value, label: MEETING_ENGINE_LABEL[value] })),
  }),
  'meeting-engine-keys': custom({ label: 'Transcription keys' }),
  'meeting-names-toggle': local({ label: 'Name speakers on calls', platforms: desktopOnly }),
  'meeting-analysis-model': model({ path: 'meetingAnalysisModel', label: 'Analysis' }),
  'meeting-cleanup-model': model({ path: 'meetingCleanupModel', label: 'Clean-up' }),
  'meeting-research-model': model({ path: 'meetingResearchModel', label: 'Research' }),
  'meeting-analyse-seconds': number({
    path: 'meetingAnalyseSeconds',
    label: 'Update notes every',
    unit: 'seconds',
  }),
  'meeting-research-seconds': number({
    path: 'meetingResearchSeconds',
    label: 'Research at most every',
    unit: 'seconds',
  }),
  'prompt:meeting.now': prompt({ promptId: 'meeting.now', title: 'Now' }),
  'prompt:meeting.notes': prompt({ promptId: 'meeting.notes', title: 'Notes' }),
  'prompt:meeting.actions': prompt({ promptId: 'meeting.actions', title: 'Actions' }),
} as const;
