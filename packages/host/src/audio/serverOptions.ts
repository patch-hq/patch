import type { SpeakerStamp } from '@patch/wire';
import type { Logger } from 'pino';
import type { CallRegistry } from '../calls/callRegistry.js';
import type {
  CallMode,
  CatalogProvider,
  DictationEngine,
  SpeechToTextEngine,
  VideoSharpness,
  VoiceAgentSetting,
  VoiceCatalogEntry,
  VoiceConfig,
  VoiceHostFacts,
  VoiceTones,
} from '@patch/wire/audio';
import type { Open, TtsBackendId, VoiceProfile } from '@patch/wire';
import type { ClaudeSubscriptionModelOptions } from './cascade-claude.js';
import type { CostLimits } from './call-cost-guard.js';
import type { DeviceVoiceDeps } from './deviceVoice.js';
import type { ElevenLabsAgentRegistry } from './elevenlabs-registry.js';
import type { ElevenLabsFetch, ElevenLabsWsCtor } from './elevenlabs-agent.js';
import type { KeySource } from './keySource.js';
import type { ManagerVoiceTools } from './managerVoice.js';
import type { LiveRecognizer } from './parakeet-live.js';
import type { OpenAIWsCtor } from './openai-realtime.js';
import type { ProviderLimits } from './providerLimits.js';
import type { SessionDeps, SessionInit, SessionState } from './session.js';
import type { TurnDetector } from './smartTurn.js';
import type { TtsBackend, TtsSpeaker } from './tts.js';
import type { Vad } from './vad.js';
import type { VoiceAgentLink } from './voiceAgent.js';
import type { VoiceSessionLike, VoiceTimeline } from './voice-session-like.js';
import type { VoiceToolbox } from './voiceTools.js';
import type { EngineCosting } from './voiceCost.js';
import type { WhisperBackend } from './whisper.js';

export interface AudioServerOptions {
  /** The Unix socket it listens on (`localSocketPath`); only this host's relay bridge dials it. */
  socketPath: string;
  logger: Logger;
  /** The account public key voice tokens are verified against. */
  accountPublicKey: string;
  whisper: WhisperBackend;
  tts: TtsSpeaker;
  /** A fresh VAD per use; throws VoiceComponentMissingError when the host has no voice component. */
  makeVad: () => Vad;
  submitUserTurn: SessionDeps['submitUserTurn'];
  /** Spec/07 § Permission prompts during voice: a spoken yes/no resolves a pending permission. */
  getPendingPermission?: SessionDeps['getPendingPermission'];
  resolvePermission?: SessionDeps['resolvePermission'];
  /** The configured Kokoro voice, read on every synthesis. Absent: the sidecar's own default. */
  getTtsVoice?: SessionDeps['getTtsVoice'];
  /** The settings below are read at each session's start, so a change applies to the next call. */
  getVoiceConfig: () => VoiceConfig;
  getVoiceAgent: () => VoiceAgentSetting;
  getVoiceTones: () => VoiceTones;
  getCallMode: () => CallMode;
  getTtsBackend: () => TtsBackendId;
  /** This host's latest read of a provider's models and voices; a stored choice it no longer lists is refused. */
  getVoiceCatalog?: (provider: CatalogProvider) => VoiceCatalogEntry | undefined;
  /** Each device's own dictation engine, by surface id. */
  getDeviceDictation?: () => Record<string, Open<DictationEngine>> | undefined;
  /** Builds the backend for the account's `speechToText` choice, after readiness says this host can run it. */
  resolveSpeechToText: (engine: SpeechToTextEngine) => WhisperBackend;
  /** What this host reports about itself (spec/07 § Readiness): a session is refused for the reason surfaces were told. */
  voiceFacts: () => VoiceHostFacts;
  /**
   * Provider keys, read at each session's start. A surface configured for a
   * provider with no key is refused with `voice_key_missing`.
   */
  geminiApiKey?: KeySource;
  openaiApiKey?: KeySource;
  groqApiKey?: KeySource;
  anthropicApiKey?: KeySource;
  /** The workspace an organisation-level Anthropic key works in. */
  anthropicWorkspaceId?: KeySource;
  deepgramApiKey?: KeySource;
  /** For ElevenLabs Agents calls and ElevenLabs dictation. */
  elevenLabsApiKey?: KeySource;
  /** The host's streaming recogniser, for dictation on `host`. Absent: such a session is refused. */
  liveRecognizer?: LiveRecognizer;
  /** Test seams: WebSocket constructor and URL a Deepgram dictation dials. */
  deepgramWsCtor?: typeof import('ws').default;
  deepgramWsUrl?: string;
  /** Test seams for ElevenLabs dictation. */
  elevenlabsWsCtor?: typeof import('ws').default;
  elevenlabsWsUrl?: string;
  /** Test seams for an ElevenLabs Agents call. */
  elevenLabsWsCtor?: ElevenLabsWsCtor;
  elevenLabsFetch?: ElevenLabsFetch;
  elevenLabsApiBase?: string;
  /** The permanent ElevenLabs agents calls run on. Required with an ElevenLabs key. */
  elevenLabsAgents?: ElevenLabsAgentRegistry;
  /** A text to speech engine by id, for the Local voice agent's own speech engine. */
  ttsFor?: (id: TtsBackendId) => TtsBackend;
  /** Smart Turn, when this host has the model (rejects when it has not). */
  loadTurnDetector?: () => Promise<TurnDetector>;
  /** Test seam: the network the Local voice agent's text model is reached over. */
  cascadeFetch?: typeof fetch;
  /** What the Local voice agent's Claude subscription models run on. */
  claudeSubscription?: Omit<ClaudeSubscriptionModelOptions, 'model'>;
  /** The voice agent's tools and the chat's start context. Required to run a voice agent call. */
  voiceAgentLink?: VoiceAgentLink;
  getVoiceInstructions?: () => string;
  getVideoSharpness?: () => VideoSharpness;
  /** Spend guards, read on every check so a change reaches a running call. */
  getCallCostLimits?: () => CostLimits;
  /** The tools a hosted voice is given on a call to the Manager. A hosted call to the Manager without them is refused. */
  managerVoice?: ManagerVoiceTools;
  /** The MCP servers' tools and the Patch tool groups turned off, for every hosted call. */
  voiceToolbox?: VoiceToolbox;
  /** A voice device's spoken-aloud prompt, voice profiles and speaker model. Absent: a device runs like an app. */
  deviceVoice?: () => DeviceVoiceDeps;
  /** The account's voice profiles and guest prompt. */
  people?: () => { profiles: readonly VoiceProfile[]; guestPrompt: string };
  /** Whether the chat a session declares exists, checked before any audio is accepted. */
  chatExists: (chatId: string) => boolean;
  maxConcurrentSessions: number;
  /** Heartbeat interval on an app session; the wire's default when absent. */
  heartbeatIntervalMs?: number;
  /** How long an app session's surface may send nothing before the session is ended. */
  silentSessionMs?: number;
  /** Every call this host holds: the audio sessions report to it, and it decides who may dial in. */
  calls: CallRegistry;
  /** Called when the last open session ends. */
  onIdle?: () => void;
  /** A physical voice-device session opened (`active: true`) or closed. */
  onDeviceSession?: (deviceId: string, active: boolean) => void;
  /** Any session closed; `wasPhoneCall` is true for a phone-side `voice-call`. */
  onSessionClosed?: (info: { wasPhoneCall: boolean }) => void;
  /** The timeline a hosted session writes its exchanges into. Required to run a hosted session. */
  makeTimeline?: (init: SessionInit, speaker?: () => SpeakerStamp | undefined) => VoiceTimeline;
  /** A call or hands-free session started. */
  onCallStarted?: (init: SessionInit, callId?: string) => void;
  /** A redial put a call dropped by a host restart on a new session; fired once, after it is open. */
  onCallRestored?: (chatId: string) => void;
  /** A call or hands-free session ended; fired once, after `onSessionClosed`, with what it used. */
  onCallEnded?: (info: {
    init: SessionInit;
    callId?: string;
    chatId: string;
    startedAt: number;
    endedAt: number;
    engine: EngineCosting;
    /** The sentence the call bar showed, when the call ended in error. */
    failure?: string;
  }) => void;
  /** What this host knows about providers out of credits; a call needing one is refused before it dials. */
  providerLimits?: ProviderLimits;
  /** A call was refused before it dialled: `chatId` gets the line. */
  onCallRefused?: (info: { chatId: string; message: string }) => void;
  /** A call's provider session reached its limit and the call went on in a new one. */
  onProviderSessionSwitched?: (info: { init: SessionInit; chatId: string }) => void;
  /** A call that moved here from another host has its line: its voice says where the user is. */
  onCallArrived?: (info: { sessionId: string; chatId: string }) => void;
  /** Test hooks. */
  nowMs?: () => number;
  geminiWsCtor?: new (url: string) => import('ws').WebSocket;
  geminiWsUrl?: string;
  openaiWsCtor?: OpenAIWsCtor;
  openaiFetch?: typeof fetch;
  openaiSecretsUrl?: string;
  openaiWsUrl?: string;
}

export type ClipOutcome = 'played' | 'cut_off' | 'no_call';

export interface AudioServerHandle {
  /** Number of active authenticated voice sessions. */
  activeCount(): number;
  /** True iff a phone-side `voice-call` session is active; device sessions are excluded. */
  phoneCallActive(): boolean;
  getSessionState(sessionId: string): SessionState | undefined;
  /** The open sessions currently aimed at `chatId`. */
  sessionsOnChat(chatId: string): VoiceSessionLike[];
  /** One open session by id; undefined once it has closed. */
  sessionById(sessionId: string): VoiceSessionLike | undefined;
  /** The call is on `chatId` now: aim its open session there. */
  retargetCall(sessionId: string, chatId: string): void;
  /** The call record an open session carries; undefined for a voice device's. */
  callOfSession(sessionId: string): string | undefined;
  /** Why a voice agent call could not open here now, or null: what `session_start` would refuse it with. */
  callRefusal(): string | null;
  /** Close the session now for `reason`, as the call's record asks. */
  closeLine(sessionId: string, reason: string): void;
  /** Push a focus-change to whatever session belongs to this surface. */
  setFocusForSurface(surfaceId: string, chatId: string): void;
  /** DEV/TEST seam: inject a transcribed utterance into the open session for `surfaceId`. False when it has none. */
  injectUtterance(surfaceId: string, text: string): boolean;
  /** DEV/TEST seam: speak `text` straight to the open session for `surfaceId`, bypassing STT and the chat turn. */
  speakCanned(surfaceId: string, text: string): boolean;
  /**
   * Speak `text` into the app call the user is most recently active on, rather than ringing a
   * user who is already connected. False when no session is open: the caller's cue to ring.
   */
  interruptOpenCall(text: string): boolean;
  /**
   * The agent hangs up (`patch_end_call`): say `goodbye` if given, then close every open app
   * call on `chatId` with `ended_by_agent`. Resolves false when no call is open on that chat.
   */
  endOpenCall(chatId: string, goodbye?: string): Promise<boolean>;
  /** Play 24 kHz mono PCM into the call open on `chatId` and resolve when it has played. */
  playClip(chatId: string, pcm24: Int16Array): Promise<ClipOutcome>;
  /** The ids of the app calls open on `chatId`. */
  openCallIdsOn(chatId: string): string[];
  /** The voice agent hangs up its own call (closed `ended_by_agent`). Throws when the session is not open. */
  endSession(sessionId: string): void;
  /** The user ended the call: closed with `ended`, and the surface stops speaking at once. */
  endSessionNow(sessionId: string): void;
  close(): Promise<void>;
}
