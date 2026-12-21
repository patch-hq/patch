// Audio WSS endpoint — `wss://daemon:3003/audio/<sessionId>` (group 13).
//
// Surfaces (web/desktop/mobile) and the voice-device firmware open this WS
// after minting a one-shot voice token from the patch server's
// `POST /api/voice/token`. The first frame MUST be `audio.session_start`
// carrying the token; the host verifies, accepts, and from there
// interleaves JSON control envelopes (encoded via `@patch/wire/audio`)
// with binary PCM16 frames.
//
// Concurrency cap (per spec/07): 4 on Groq, 3 on local Whisper. The 5th
// session is closed with an `audio.error { code: 'concurrency_cap' }`.

import { DeviceAudioSink } from './deviceAudioSink.js';
import type { CallRegistry } from '../calls/callRegistry.js';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Logger } from 'pino';
import {
  AudioEvent,
  AudioSessionStartEvent,
  decodeAudio,
  encodeAudio,
  validateDeviceIdCoupling,
  draftDictationHostId,
  deriveVoiceSurface,
  voiceBackendFor,
  dictationEngineFor,
  type DictationEngine,
  gapsFor,
  needsFor,
  onCallOf,
  refusalMessage,
  type VoiceFeature,
  type VoiceHostFacts,
  DEFAULT_VOICE_CONFIG,
  DEFAULT_CALL_MODE,
  type CallMode,
  type AudioCallLogEvent,
  DEFAULT_VOICE_AGENT,
  VOICE_AGENT_ENGINES,
  DIRECT_PROVIDER_SURFACES,
  soundConfig,
  toneFor,
  setupVoice,
  hostedAgent,
  localAgent,
  localModelOf,
  CatalogProvider,
  LocalModelProvider,
  type VoiceAgentSetting,
  type VoiceCatalogEntry,
  type VoiceTones,
  type AudioErrorCode,
  type AudioSessionRole,
  type AudioSurfaceKind,
  type LiveCallCost,
  SpeechToTextEngine,
  type VideoSharpness,
  type VoiceBackend,
  type VoiceConfig,
} from '@patch/wire/audio';
import { VoiceSession, type SessionDeps, type SessionInit, type SessionState } from './session.js';
import { VoiceComponentMissingError } from '../voiceComponent.js';
import { limitAudioError, type ProviderLimits } from './providerLimits.js';
import { RECONNECT_BURST, RECONNECT_BURST_WINDOW_MS } from './providerClose.js';
import { MockVad, type Vad } from './vad.js';
import { MicLevelWatch, micSilentMessage } from './micLevel.js';
import { startCallHeartbeat, type CallHeartbeat } from './call-heartbeat.js';
import type { WhisperBackend } from './whisper.js';
import type { TtsBackend, TtsSpeaker } from './tts.js';
import type { TurnDetector } from './smartTurn.js';
import { GeminiLiveSession } from './gemini-live.js';
import { HandsFreeGate } from './hands-free-gate.js';
import { FollowUpWindow } from './follow-up.js';
import { CascadeSession, optionalTurnDetector } from './cascade.js';
import { chatModel } from './cascade-model.js';
import { claudeSubscriptionModel, type ClaudeSubscriptionModelOptions } from './cascade-claude.js';
import { continuedMessage, hostBackMessage, type VoiceAgentLink } from './voiceAgent.js';
import { voiceAgentChoiceRefusal } from './voiceCatalog.js';
import { isManagerCall } from './chatLookup.js';
import type { ManagerVoiceTools } from './managerVoice.js';
import type { VoiceToolbox } from './voiceTools.js';
import { OpenAIRealtimeSession, type OpenAIWsCtor } from './openai-realtime.js';
import { OpenAIDirectSession, isDirectSession } from './openai-direct.js';
import { CallClips } from './callClips.js';
import {
  ElevenLabsAgentSession,
  type ElevenLabsWsCtor,
  type ElevenLabsFetch,
} from './elevenlabs-agent.js';
import type { ElevenLabsAgentRegistry } from './elevenlabs-registry.js';
import { takesVideo, type VoiceSessionLike, type VoiceTimeline } from './voice-session-like.js';
import {
  costLimitMessage,
  startCostGuard,
  type CostGuard,
  type CostLimits,
} from './call-cost-guard.js';
import { liveCallCost, mergeEngineCostings, type EngineCosting } from './voiceCost.js';
import type { CallCarry } from './voiceAgentCall.js';
import { verifyVoiceToken, VoiceTokenError, type VoiceTokenClaims } from '@patch/auth';
import { readKey, type KeySource } from './keySource.js';
import type { DictationSession } from './dictation.js';
import { DeepgramDictationSession } from './deepgram-dictation.js';
import { ElevenLabsDictationSession } from './elevenlabs-dictation.js';
import { HostDictationSession } from './host-dictation.js';
import type { LiveRecognizer } from './parakeet-live.js';
import {
  CLIENT_TOO_OLD_REASON,
  CLOSE_CLIENT_TOO_OLD,
  type TtsBackendId,
  requireKnownTtsBackend,
  requireKnown,
  type Open,
  type VoiceProfile,
} from '@patch/wire';
import {
  SUBSCRIPTION_PROVIDER,
  modeRequiresAddress,
  type KeyedLocalProvider,
} from '@patch/wire/audio';
import { appSpeakerInstruction, type DeviceVoiceDeps } from './deviceVoice.js';

const AUDIO_PATH_PREFIX = '/audio/';

// Explicit WS close codes for rejected audio sessions (E1-d4), mirroring the
// /ws hub convention (4400 malformed-frame, 4401 auth). A bare `ws.close()`
// surfaces to the client as code 1005 (no status) with an empty reason, which
// hides WHY the session was rejected from anything inspecting the close frame
// (the preceding audio.error event carries the code, but the close frame must
// be explicit too). Application close codes live in the 4000–4999 range.
const CLOSE_BAD_FRAME = 4400;
const CLOSE_AUTH_FAILED = 4401;
const CLOSE_NORMAL = 1000;

/**
 * An app session whose surface has sent nothing for this long is over (spec/02
 * § Self-update holds for calls): a live app streams its microphone and
 * answers the heartbeat every second, so only a connection that died without
 * closing goes this quiet. Left open, it would hold every update for ever.
 */
export const SILENT_SESSION_MS = 5 * 60_000;
const SILENT_SWEEP_MS = 60_000;
/** Close reason the clients read as 'the agent hung up' (spec/07). */
const END_BY_AGENT = 'ended_by_agent';
/** Close reason for a call the user ended: every surface stops speaking at once (spec/07 § Ending a call). */
const END_BY_USER = 'ended';

/** Map an audio error code to its WS close code. Auth/token failures → 4401; everything else (frame/session/capacity/backend) → 4400. */
/**
 * A WS close reason is capped at 123 BYTES, not characters — a message with
 * any multi-byte character in it (the "→" in `Settings → Voice`) sliced by
 * length throws inside `ws.close()` and the refusal never closes the socket.
 * Cut on a UTF-8 character boundary instead.
 */
export function closeReason(message: string): string {
  let out = '';
  let bytes = 0;
  for (const ch of message) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (bytes + n > 123) break;
    out += ch;
    bytes += n;
  }
  return out;
}

function closeCodeFor(code: AudioErrorCode): number {
  switch (code) {
    case 'auth_failed':
    case 'token_expired':
    case 'token_replayed':
      return CLOSE_AUTH_FAILED;
    case 'client_too_old':
      return CLOSE_CLIENT_TOO_OLD;
    default:
      return CLOSE_BAD_FRAME;
  }
}

export interface AudioServerOptions {
  /** Called when the last open session ends. */
  onIdle?: () => void;
  port: number;
  logger: Logger;
  /** The account public key voice tokens are verified against. */
  accountPublicKey: string;
  whisper: WhisperBackend;
  tts: TtsSpeaker;
  /** Build a per-session VAD (factory so each session gets a fresh state). */
  makeVad?: () => Vad;
  /**
   * Submit the user-turn to the host's chat pipeline. The audio server
   * is intentionally agnostic to the host internals — wire it up at
   * host construct time.
   */
  submitUserTurn: SessionDeps['submitUserTurn'];
  /**
   * Spec/07 ## Permission prompts during voice — wired to the host so a
   * spoken yes/no mid-call resolves a pending permission via the STT path.
   * Optional: the in-process audio smoke tests don't run a host.
   */
  getPendingPermission?: SessionDeps['getPendingPermission'];
  resolvePermission?: SessionDeps['resolvePermission'];
  /**
   * Returns the currently configured Kokoro voice name. Read on every TTS
   * synthesis call so a settings change takes effect on the next utterance
   * without restarting an open session. Optional: when absent, the sidecar
   * uses its own default voice.
   */
  getTtsVoice?: SessionDeps['getTtsVoice'];
  /**
   * Live read of the account's per-surface voice config (spec/07 § Voice — a
   * config matrix), same pattern as `getTtsVoice` — read on every new
   * session so a settings change takes effect on the next call without a
   * host restart. Absent (the in-process audio smoke tests don't wire a
   * host) behaves as `DEFAULT_VOICE_CONFIG` (every surface on `local`/
   * `direct`).
   */
  getVoiceConfig?: () => VoiceConfig;
  /**
   * The account's voice agent setup (spec/07 § The voice agent), read per
   * session like `getVoiceConfig`. Absent: `DEFAULT_VOICE_AGENT`.
   */
  getVoiceAgent?: () => VoiceAgentSetting;
  /** Tone texts by voice (`voiceTones`), read per session. */
  getVoiceTones?: () => VoiceTones;
  /**
   * This host's latest read of a provider's models and voices (voiceCatalog.ts).
   * A stored choice the read no longer lists is refused at session start.
   */
  getVoiceCatalog?: (provider: CatalogProvider) => VoiceCatalogEntry | undefined;
  /** Each device's own dictation engine, by surface id (`deviceDictation`), read per session. */
  getDeviceDictation?: () => Record<string, Open<DictationEngine>> | undefined;
  /**
   * Builds the backend for the account's `speechToText` choice (stt-engines.ts),
   * after readiness has said this host can run it. Absent (in-process tests):
   * `whisper` is used as is.
   */
  resolveSpeechToText?: (engine: SpeechToTextEngine) => WhisperBackend;
  /** How a voice device answers, like every call button (`callMode`). */
  getCallMode?: () => CallMode;
  /**
   * What this host reports about itself (spec/07 § Readiness): the same facts
   * it publishes to surfaces, so the host refuses a session for exactly the
   * reason a surface told the user about. Absent (in-process tests): the keys
   * given below, every on-device engine present.
   */
  voiceFacts?: () => VoiceHostFacts;
  /** The engine that speaks on this host. Absent: Kokoro. */
  getTtsBackend?: () => TtsBackendId;
  /**
   * GEMINI_API_KEY. Required to construct a `GeminiLiveSession` — absent (or
   * empty) on a surface configured for `backend: 'gemini'` rejects the
   * connection with `audio.error {code: 'voice_key_missing'}` rather than
   * silently falling back to `local` (NO SILENT FALLBACK). Read at each
   * session's start (keySource.ts), so a key changed in Settings applies to
   * the next session without a restart.
   */
  geminiApiKey?: KeySource;
  /**
   * OPENAI_REALTIME_API_KEY. Required to construct an `OpenAIRealtimeSession`
   * — absent on a surface configured for `backend: 'openai'` rejects the
   * connection with `audio.error {code: 'voice_key_missing'}` (NO SILENT
   * FALLBACK). Read at each session's start, like `geminiApiKey`.
   */
  openaiApiKey?: KeySource;
  /** The account's Groq key, for a Local voice agent on a Groq model. */
  groqApiKey?: KeySource;
  /** The account's Anthropic key, for a Local voice agent on a Claude model. */
  anthropicApiKey?: KeySource;
  /** The workspace an organisation-level Anthropic key works in. */
  anthropicWorkspaceId?: KeySource;
  /**
   * DEEPGRAM_API_KEY, for dictation on `deepgram` (deepgram-dictation.ts).
   * Absent: such a session is refused with `voice_key_missing`.
   */
  deepgramApiKey?: KeySource;
  /**
   * The host's streaming recogniser, for dictation on `host` (host-dictation.ts).
   * Absent: such a session is refused with `whisper_unavailable`.
   */
  liveRecognizer?: LiveRecognizer;
  /** Test seam: the WebSocket constructor and URL a Deepgram dictation dials. */
  deepgramWsCtor?: typeof import('ws').default;
  deepgramWsUrl?: string;
  /** ELEVEN_LABS_API_KEY, for dictation on `elevenlabs` (elevenlabs-dictation.ts). */
  elevenlabsApiKey?: KeySource;
  /** Test seam: the WebSocket constructor and URL an ElevenLabs dictation dials. */
  elevenlabsWsCtor?: typeof import('ws').default;
  elevenlabsWsUrl?: string;
  /**
   * ELEVEN_LABS_API_KEY. Required to construct an `ElevenLabsAgentSession` —
   * absent on a surface configured for `backend: 'elevenlabs'` rejects the
   * connection with `audio.error {code: 'voice_key_missing'}` (NO SILENT FALLBACK).
   */
  elevenLabsApiKey?: KeySource;
  /** Test seams: the WebSocket constructor, REST fetch and API base an ElevenLabs session uses. */
  elevenLabsWsCtor?: ElevenLabsWsCtor;
  /** A text to speech engine by id, for the Local voice agent's own choice of speech engine. */
  ttsFor?: (id: TtsBackendId) => TtsBackend;
  /** Smart Turn, when this host has the model (rejects when it has not): a Local call's end-of-turn. */
  loadTurnDetector?: () => Promise<TurnDetector>;
  /** Test seam: the network the Local voice agent's text model is reached over. */
  cascadeFetch?: typeof fetch;
  /** What the Local voice agent's Claude subscription models run on: Claude Code, through the host's account gate. */
  claudeSubscription?: Omit<ClaudeSubscriptionModelOptions, 'model'>;
  /** The permanent ElevenLabs agents calls run on (elevenlabs-registry.ts). Required with an ElevenLabs key. */
  elevenLabsAgents?: ElevenLabsAgentRegistry;
  elevenLabsFetch?: ElevenLabsFetch;
  elevenLabsApiBase?: string;
  /**
   * spec/07 § The voice agent and the chat's agent — the voice agent's tools
   * the host answers (pass to agent, check status, look back, switch chat) and
   * the chat's start context. Required to run a voice agent call at all.
   */
  voiceAgentLink?: VoiceAgentLink;
  /** spec/07 § Voice instructions — the account's voice instructions, read at each call's start. */
  getVoiceInstructions?: () => string;
  /** spec/07 § Video on a call — how sharp a call's frames are (`videoSharpness`), read at each call's start. */
  getVideoSharpness?: () => VideoSharpness;
  /** spec/07 § Spend guards — the warning and shut-off amounts, read on every check so a change reaches a running call. */
  getCallCostLimits?: () => CostLimits;
  /**
   * spec/07 § A call to the Manager — the tools a hosted voice is given on a
   * call to the Manager chat, in place of handing off to the Manager's agent.
   * A hosted call to the Manager on a server without them is refused.
   */
  managerVoice?: ManagerVoiceTools;
  /** The MCP servers' tools and the Patch tool groups turned off, for every hosted call (spec/07 § Voice tools). */
  voiceToolbox?: VoiceToolbox;
  /**
   * A voice device's sessions (spec/16 § Speaking aloud, § Who is speaking):
   * the spoken-aloud prompt, the voice profiles and the speaker model. Absent
   * means a device's session is run like an app's.
   */
  deviceVoice?: () => DeviceVoiceDeps;
  /** The account's voice profiles and guest prompt (spec/16 § Who is speaking). */
  people?: () => { profiles: readonly VoiceProfile[]; guestPrompt: string };
  /**
   * Existence check for the chat declared in `audio.session_start` (E1-d3).
   * A voice session must be bound to a real chat BEFORE any audio is
   * accepted — otherwise the host would run the whole STT pipeline only to
   * fail late with a generic `sdk_error` when `submitUserTurn` cannot find
   * the chat. Returning false here rejects the session at session_start time
   * with a specific `session_not_found`. Checks in-memory chat state and the
   * on-disk meta store (a chat resumable from disk still exists).
   */
  chatExists: (chatId: string) => boolean;
  /**
   * Concurrency cap. Host picks based on the active Whisper backend.
   * Default 4 (matches Groq budget per spec).
   */
  maxConcurrentSessions?: number;
  /** Heartbeat interval on an app call. Tests shorten it; production uses the wire's. */
  heartbeatIntervalMs?: number;
  /** How long a session may be silent before it is ended, and how often that is checked. Tests shorten them. */
  silentSessionMs?: number;
  silentSweepMs?: number;
  /** Every call this host holds: the audio sessions report to it, and it decides who may dial in. */
  calls: CallRegistry;
  /**
   * Fired when a physical voice-device session (surfaceKind === 'device')
   * opens (`active: true`) or closes (`active: false`). The host wires this
   * to emit a `device.session` wire event so surfaces can show the "mid-session"
   * pill on the voice device (spec/16). Not
   * fired for app surfaces (web/desktop/mobile) — those are not voice devices.
   */
  onDeviceSession?: (deviceId: string, active: boolean) => void;
  /**
   * Fired when ANY voice session closes. The device control plane (F2) uses
   * this to drain its queue when a phone Manager call ends — a queued device
   * ring/wake can then proceed (spec/16 §Concurrency). `wasPhoneCall` is true
   * iff the closed session was a phone-side `voice-call` (web/desktop/mobile).
   */
  onSessionClosed?: (info: { wasPhoneCall: boolean }) => void;
  /**
   * spec/07 § Keeping voice and text as one conversation — the timeline a
   * hosted (fast-voice) session writes its exchanges into. Required to run a
   * hosted session at all.
   */
  makeTimeline?: (init: SessionInit) => VoiceTimeline;
  /** spec/07 § Call cost — a call or hands-free session started. */
  onCallStarted?: (init: SessionInit, callId?: string) => void;
  /**
   * spec/07 § A dropped call comes back — the host restarted, and a redial put the
   * call on a new session. Fired once, after the new session is open, for the chat to say so.
   */
  onCallRestored?: (chatId: string) => void;
  /**
   * spec/07 § Call cost — a call or hands-free session ended. Fired once per
   * session, after `onSessionClosed`, with what it used.
   */
  onCallEnded?: (info: {
    init: SessionInit;
    /** The call record the session carried, when one did. */
    callId?: string;
    chatId: string;
    startedAt: number;
    endedAt: number;
    engine: EngineCosting;
    /** Why the call ended in error (the sentence the call bar showed), when it did. */
    failure?: string;
  }) => void;
  /** What this host knows about providers out of credits; a call needing one is refused before it dials. */
  providerLimits?: ProviderLimits;
  /** A call was refused before it dialled (a provider out of credits): `chatId` gets the line. */
  onCallRefused?: (info: { chatId: string; message: string }) => void;
  /**
   * spec/07 § A provider's session limit — a call's provider session reached its
   * limit and the call went on in a new one, on `chatId`.
   */
  onProviderSessionSwitched?: (info: { init: SessionInit; chatId: string }) => void;
  /** Test hooks. */
  nowMs?: () => number;
  /**
   * Test hook: substitute the WebSocket constructor a native-tier session
   * uses to dial Gemini Live, so the audio-server test suite can exercise the
   * real tier-selection branch end-to-end without opening a real connection
   * (mirrors `makeVad` above). Threaded straight to
   * `GeminiLiveDeps.wsCtor`.
   */
  geminiWsCtor?: new (url: string) => import('ws').WebSocket;
  /** Test hook: override the Gemini Live connect URL. Threaded to `GeminiLiveDeps.wsUrl`. */
  geminiWsUrl?: string;
  /** Test hook: substitute the WebSocket constructor for OpenAI Realtime. */
  openaiWsCtor?: OpenAIWsCtor;
  /** Test seam: the fetch that mints an OpenAI client secret for a surface's direct session. */
  openaiFetch?: typeof fetch;
  /** Test seam: override the OpenAI client secrets URL. */
  openaiSecretsUrl?: string;
  /** Test hook: override the OpenAI Realtime connect URL. */
  openaiWsUrl?: string;
}

export interface AudioServerHandle {
  address(): AddressInfo;
  /** Number of active authenticated voice sessions. */
  activeCount(): number;
  /**
   * True iff a phone-side `voice-call` session is currently active (spec/16
   * §Concurrency: phone-active-call beats every device). Excludes device
   * sessions — those are `voice-device-conv`.
   */
  phoneCallActive(): boolean;
  /** Inspect a session's state (test/diagnostics). */
  getSessionState(sessionId: string): SessionState | undefined;
  /** The open sessions currently aimed at `chatId` (pushes from the chat). */
  sessionsOnChat(chatId: string): VoiceSessionLike[];
  /** One open session by id; undefined once it has closed. */
  sessionById(sessionId: string): VoiceSessionLike | undefined;
  /**
   * spec/07 § A call stays on its chat — the voice agent moved the call to
   * `chatId`: the session, the announced call and the surface's call bar all
   * follow it.
   */
  retargetCall(sessionId: string, chatId: string): void;
  /** Close the session now for `reason`, as the call's record asks (a move, a pause, a call that ended). */
  closeLine(sessionId: string, reason: string): void;
  /** Push a focus-change to whatever session belongs to this surface. */
  setFocusForSurface(surfaceId: string, chatId: string): void;
  /**
   * DEV/TEST seam (spec/07): inject a transcribed utterance into the open
   * session for `surfaceId`, exactly as the STT pipeline would on
   * end-of-utterance. Returns false if the surface has no active session.
   */
  injectUtterance(surfaceId: string, text: string): boolean;
  /**
   * DEV/TEST seam (spec/16 — F1-audible verification): synthesise `text` via
   * Kokoro and stream it straight to the open session for `surfaceId`, BYPASSING
   * STT and the SDK turn. This proves the device speaker audibly renders a TTS
   * reply over the proven-clean 24k→16k→device audio path, independently of
   * whether the live Claude reply completes. Returns false if the surface has
   * no active session.
   */
  speakCanned(surfaceId: string, text: string): boolean;
  /**
   * spec/07 § Which surface it reaches — speak `text` into a sustained session
   * that is ALREADY open, rather than ringing a user who is plainly already
   * connected. This is the whole outbound half of a `working` session (spec/07
   * § Session modes): its ordinary replies aren't spoken, so a deliberate
   * interrupt is the only thing that ever comes out of it. Returns false when
   * no session is open, which is the caller's cue to ring.
   */
  interruptOpenCall(text: string): boolean;
  /**
   * The agent hangs up (`patch_end_call`, spec/07 § The agent ends the call):
   * say `goodbye` if given, then close every open app call on `chatId` with the
   * reason `ended_by_agent`, which clients treat as a clean hang-up, not a
   * dropped line. Resolves false when no call is open on that chat.
   */
  endOpenCall(chatId: string, goodbye?: string): Promise<boolean>;
  /**
   * `patch_play_audio`: play 24 kHz mono PCM into the call open on `chatId`, once what its voice
   * is saying has been sent, and resolve when it has played. `no_call` when none is open.
   */
  playClip(chatId: string, pcm24: Int16Array): Promise<ClipOutcome>;
  /** The ids of the app calls open on `chatId`: what an agent's call tools act on. */
  openCallIdsOn(chatId: string): string[];
  /**
   * The voice agent hangs up its own call (its end_call tool): closed with
   * `ended_by_agent`, the same clean end as `endOpenCall`. Throws when the
   * session is not open.
   */
  endSession(sessionId: string): void;
  /** The user ended the call (`voice.end_call_request`): closed with `ended`, and the surface stops speaking at once. */
  endSessionNow(sessionId: string): void;
  close(): Promise<void>;
}

/** What a call has cost so far across every provider session it has run (spec/07 § Call cost). */
function runningCost(active: ActiveCall): LiveCallCost {
  return liveCallCost(
    mergeEngineCostings([...active.priorEngines, active.session.engineCosting()]),
  );
}

export type ClipOutcome = 'played' | 'cut_off' | 'no_call';

interface ActiveConnection {
  /** The session's id on the wire: its frames name it, whichever connection carries them. */
  id: string;
  /**
   * The connection the session is on now. A held call's session outlives its
   * connection and is put on the next one (spec/07 § A dropped call comes back),
   * so everything the session sends goes through this.
   */
  link: { socket: WebSocket };
  /** A voice device's reply audio, paced to its buffer (spec/16 § Audio WSS). */
  audioSink?: DeviceAudioSink;
  /** Set while the device's line is down and the session waits for it to resume. */
  held?: { since: number };
  /** The call (`CallRegistry`) this session carries, for an app call. */
  callId?: string;
  /** The session was ended on purpose (the user, the agent, a transfer, an error, shutdown): not a drop. */
  endedHere?: boolean;
  /**
   * When this session's surface last showed the user was at it — a mic frame,
   * an utterance, a control frame. An interrupt goes to the surface the user is
   * actually in front of (spec/07 § Which surface it reaches), and with a desk
   * session and a phone in a pocket both open, that is the one still hearing
   * something.
   */
  lastActivityAt: number;
  /** When its surface last sent anything at all: a mic frame, a heartbeat's echo, a control frame. */
  lastInboundAt: number;
  surfaceId: string;
  accountId: string;
  surfaceKind: AudioSurfaceKind;
  role: AudioSessionRole;
  /** Set for `device` sessions only — drives the `onDeviceSession(_, false)` on close. */
  deviceId?: string;
  /** An app call's heartbeat (spec/07 § A dropped call comes back). */
  heartbeat?: CallHeartbeat;
  /** Call-log entries the surface sent on this session, for its closing log. */
  callLog?: AudioCallLogEvent['entries'];
}

/** An open call: a voice agent session, with what a call carries. */
interface ActiveCall extends ActiveConnection {
  kind: 'call';
  /** The provider session the call is on now; a provider's session limit swaps it. */
  session: VoiceSessionLike;
  /** Audio clips an agent plays into this call. */
  clips: CallClips;
  /** What the provider sessions that reached their limit used, oldest first (spec/07 § Call cost). */
  priorEngines: EngineCosting[];
  /** When the provider ended this call's recent sessions (the reconnect burst guard). */
  switchTimes: number[];
  /** spec/07 § Call cost — set for call / hands-free sessions only. */
  call?: {
    init: SessionInit;
    startedAt: number;
    /**
     * The check that the user's microphone works. It belongs to the call, not
     * to a provider session, so a switch-over never re-arms it, and what it
     * finds is a notice: silence never ends a call (spec/07 § Provider keys and failures).
     */
    mic: MicLevelWatch;
  };
  /** The call's spend guards (spec/07 § Spend guards); they outlive a dropped line, as the provider's meter does. */
  costGuard?: CostGuard;
  /**
   * spec/07 § Session modes — the hands-free gate in front of a provider engine.
   * Built when the session first needs it; `null` once building it failed (the
   * failure was reported, and the mic still never reaches the engine).
   */
  handsFree?: {
    make: () => HandsFreeGate | null;
    gate?: HandsFreeGate | null;
    /** The follow-up window, kept from the session's state on every mic frame (spec/07 § Session modes). */
    followUp: FollowUpWindow;
  };
}

/** An open dictation: a streaming engine turning the microphone into words. */
interface ActiveDictation extends ActiveConnection {
  kind: 'dictation';
  dictation: DictationSession;
}

type ActiveSession = ActiveCall | ActiveDictation;

const isCall = (a: ActiveSession): a is ActiveCall => a.kind === 'call';

/**
 * Lightweight JTI-replay set with TTL-based eviction (group 14, perf M1).
 *
 * Tokens have a 5-minute TTL: any JTI past its `exp` cannot be replayed
 * because the verifier rejects on expiry first. We therefore stash
 * (jti, exp) pairs and prune-on-write — the working set is bounded by
 * the number of tokens minted in the last 5 minutes, regardless of the
 * absolute uptime of the host. The previous size-cap eviction was both
 * unnecessary and could (in pathological steady-state) drop a JTI that
 * was still inside its TTL.
 */
class JtiReplayGuard {
  private readonly seen = new Map<string, number>();
  private readonly nowMs: () => number;

  constructor(nowMs?: () => number) {
    this.nowMs = nowMs ?? Date.now;
  }

  consume(jti: string, expMs: number): boolean {
    this.prune();
    if (this.seen.has(jti)) return false;
    this.seen.set(jti, expMs);
    return true;
  }

  private prune(): void {
    const now = this.nowMs();
    for (const [jti, exp] of this.seen) {
      if (exp <= now) this.seen.delete(jti);
    }
  }
}

/** How long a closing audio server waits for its clients to say goodbye. */
export const AUDIO_CLOSE_GRACE_MS = 1_000;

export async function startAudioServer(opts: AudioServerOptions): Promise<AudioServerHandle> {
  const log = opts.logger;
  const cap = opts.maxConcurrentSessions ?? 4;
  const replay = new JtiReplayGuard(opts.nowMs);
  const sessions = new Map<string, ActiveSession>();
  /** The app calls open on a chat: what an agent's call tools (end, switch) act on. */
  const openAppCallsOn = (chatId: string): ActiveCall[] =>
    [...sessions.values()]
      .filter(isCall)
      .filter(
        (a) =>
          a.role === 'voice-call' &&
          a.surfaceKind !== 'device' &&
          a.call !== undefined &&
          a.call.init.chatId === chatId,
      );
  const callEntry = (id: string): ActiveCall | undefined => {
    const active = sessions.get(id);
    return active !== undefined && isCall(active) ? active : undefined;
  };
  // surfaceId → sessionId, for focus-follow routing.
  const surfaceIndex = new Map<string, string>();
  // spec/07 § A dropped call comes back — a call's session outlives its
  // connection. When the device's line goes quiet the session is held, with its
  // provider conversation, open hand-offs and pending pushes, and the call's record
  // gives its holder one resume window to redial before it ends.
  // Connections closed on purpose (the user ending the call, the agent, a
  // transfer, an error already reported), with why: their close is not a drop,
  // and the reason is what the session's end is logged with.
  const closedHere = new Map<WebSocket, string>();
  // What ended a call in error, by session: the call's chat line says it (spec/07 § Call lines).
  const failures = new Map<string, string>();

  /** End `active` on purpose and at once: finish the session, then close its connection if open. */
  const endHere = (active: ActiveSession, code: number, reason?: string): void => {
    const socket = active.link.socket;
    const why = reason ?? 'closed';
    closedHere.set(socket, why);
    // The session ends now, provider conversation included; the close that follows finds nothing left.
    finish(active, why);
    if (socket.readyState === socket.OPEN) socket.close(code, reason);
  };

  /** The session is over: announce it, close the provider session, record what it did. */
  const finish = (active: ActiveSession, reason: string): void => {
    active.heartbeat?.stop();
    active.audioSink?.stop();
    if (isCall(active)) {
      active.clips.close();
      active.costGuard?.stop();
      active.handsFree?.followUp.close();
      void active.handsFree?.gate?.close().catch(() => undefined);
    }
    if (surfaceIndex.get(active.surfaceId) === active.id) surfaceIndex.delete(active.surfaceId);
    if (isCall(active)) void active.session.close(reason).catch(() => undefined);
    else active.dictation.close();
    if (active.deviceId !== undefined) {
      opts.onDeviceSession?.(active.deviceId, false);
    }
    // A phone-side voice-call ending lets a queued device event proceed
    // (spec/16 priority: phone-active-call > device-active-session).
    const wasPhoneCall = active.role === 'voice-call' && active.surfaceKind !== 'device';
    opts.onSessionClosed?.({ wasPhoneCall });
    if (isCall(active) && active.call) {
      opts.onCallEnded?.({
        init: active.call.init,
        ...(active.callId !== undefined ? { callId: active.callId } : {}),
        chatId: active.session.getCurrentChatId(),
        startedAt: active.call.startedAt,
        endedAt: Date.now(),
        engine: mergeEngineCostings([...active.priorEngines, active.session.engineCosting()]),
        ...(failures.has(active.id) ? { failure: failures.get(active.id)! } : {}),
      });
    }
    const stats = {
      ...(isCall(active) ? active.session.stats() : active.dictation.stats()),
      ...(isCall(active) && active.call !== undefined
        ? { micPeakDbfs: active.call.mic.peakDbfs() }
        : {}),
      ...(active.heartbeat !== undefined ? { heartbeat: active.heartbeat.stats() } : {}),
      ...(active.callLog !== undefined ? { callLog: active.callLog } : {}),
    };
    sessions.delete(active.id);
    failures.delete(active.id);
    if (sessions.size === 0) opts.onIdle?.();
    // After the session has left the map, so the registry closing it finds nothing to close again.
    if (active.callId !== undefined) opts.calls.sessionEnded(active.callId, active.id, reason);
    // Close the session with what it actually did. "Started" then "ended"
    // with nothing between them describes every possible failure equally;
    // these numbers say which one it was — no mic audio at all, audio but
    // no end-of-utterance, or a turn that ran and produced nothing.
    log.info(
      { sessionId: active.id, reason, active: sessions.size, ...stats },
      'audio: session ended',
    );
  };

  /** The device's line went quiet: keep the session, and the call's record says its holder may redial. */
  const hold = (active: ActiveCall): void => {
    active.heartbeat?.stop();
    delete active.heartbeat;
    active.session.setLine(false);
    active.held = { since: Date.now() };
    if (active.callId !== undefined) opts.calls.lost(active.callId, active.id);
    log.warn(
      { sessionId: active.id },
      'audio: line lost, holding the call for its device to resume',
    );
  };

  // spec/07 § The agent ends the call — a clean hang-up, never read as a drop.
  const hangUpByAgent = (active: ActiveSession): void => {
    // What the agent said last is still waiting to be sent to a device: let it go before the line closes.
    active.audioSink?.drain();
    endHere(active, CLOSE_NORMAL, END_BY_AGENT);
  };

  // spec/07 § Ending a call — the user hung up: the same end, but the device
  // holding the call drops what it has queued instead of playing it out. The
  // session's close shuts the provider (which cancels its response) and any TTS stream.
  const hangUpByUser = (active: ActiveSession): void => {
    endHere(active, CLOSE_NORMAL, END_BY_USER);
  };

  const speakCannedFor = (surfaceId: string, text: string): boolean => {
    const sid = surfaceIndex.get(surfaceId);
    if (!sid) return false;
    const active = callEntry(sid);
    if (!active || active.held !== undefined) return false;
    log.info(
      { surfaceId, sessionId: sid, textLen: text.length },
      'audio: speakCanned dispatching Kokoro TTS to device session',
    );
    void active.session
      .speak(text)
      .then(() => {
        log.info({ surfaceId, sessionId: sid }, 'audio: speakCanned TTS stream completed');
      })
      .catch((err: Error) => {
        log.warn({ err: err.message, surfaceId }, 'audio: speakCanned failed');
      });
    return true;
  };

  const http: Server = createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ noServer: true });

  http.on('upgrade', (req, socket, head) => {
    if (!req.url || !req.url.startsWith(AUDIO_PATH_PREFIX)) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    // `.split()` always yields >=1 element, so `[0]` is never undefined.
    const expected =
      req.url.slice(AUDIO_PATH_PREFIX.length).split('?')[0] ?? ''; /* v8 ignore next */
    if (expected.length === 0) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      handleConnection(ws, expected);
    });
  });

  function send(ws: WebSocket, ev: AudioEvent): void {
    try {
      ws.send(encodeAudio(ev));
    } catch (err) {
      log.warn({ err: (err as Error).message }, 'audio: send failed');
    }
  }

  /**
   * Why a control frame did not decode. A field this host no longer knows is a
   * surface running an older protocol (the minimum protocol rises when a field
   * is removed): it is told `client_too_old` (close 4426) so it updates instead
   * of retrying. Anything else is a malformed frame.
   */
  function decodeFailure(err: unknown): { code: AudioErrorCode; message: string } {
    const issues = (err as { issues?: Array<{ code?: string; keys?: string[] }> }).issues;
    const unknown = issues?.find((i) => i.code === 'unrecognized_keys');
    if (unknown?.keys?.length) {
      return {
        code: 'client_too_old',
        message: `${CLIENT_TOO_OLD_REASON} (sent ${unknown.keys.join(', ')})`,
      };
    }
    return { code: 'invalid_frame', message: 'decode failed' };
  }

  function handleConnection(ws: WebSocket, urlSessionId: string): void {
    let claims: VoiceTokenClaims | undefined;
    /** The connection has had its `session_start` accepted: a call or a dictation is open on it. */
    let started = false;
    /** Whether this is a sustained app session — the only kind with a mode to switch. */
    let isAppCall = false;
    /** The call this connection dialled, and the session it was put on. */
    let callId: string | undefined;
    let dialledSession: string | undefined;
    /** The session this connection is on: its own, or the held one it resumed. */
    let key = urlSessionId;
    let pendingBinaryMeta: { samples: number } | undefined;
    /**
     * The provider session the call is on now. A provider's session limit swaps
     * it for a new one mid-call (spec/07 § A provider's session limit), so
     * frames always go to the call's entry, never to a session held here.
     */
    const current = (): VoiceSessionLike | undefined => callEntry(key)?.session;
    /** The call's session for a frame only a call takes; a dictation connection that sends one is told. */
    const callSession = (frame: string): VoiceSessionLike | undefined => {
      if (sessions.get(key)?.kind === 'dictation') {
        log.warn({ sessionId: urlSessionId, frame }, 'audio: a call-only frame on a dictation');
      }
      return current();
    };

    /** What the connection's `session_start` declared, for naming it when it is refused. */
    let declared: { chatId: string; surfaceKind: AudioSurfaceKind } | undefined;

    function rejectConn(ws: WebSocket, code: AudioErrorCode, message: string): void {
      log.warn({ sessionId: urlSessionId, ...declared, code, message }, 'audio: session rejected');
      send(ws, { type: 'audio.error', code, message });
      closedHere.set(ws, `rejected: ${code}`);
      // The close frame itself, not just the preceding audio.error, says why;
      // a WS close reason is capped at 123 bytes.
      ws.close(closeCodeFor(code), closeReason(message));
    }

    /** True from the first session_start until its token is verified; frames that arrive meanwhile wait in `held`. */
    let verifying = false;
    const held: Array<[Buffer | string, boolean]> = [];

    ws.on('message', async (data: Buffer | string, isBinary: boolean) => {
      if (verifying) {
        // `ws` reuses the buffer behind `data` once this handler returns.
        held.push([typeof data === 'string' ? data : Buffer.from(data), isBinary]);
        return;
      }
      await onFrame(data, isBinary);
      if (ws.readyState !== ws.OPEN) held.length = 0;
      for (const [d, b] of held.splice(0)) await onFrame(d, b);
    });

    async function onFrame(data: Buffer | string, isBinary: boolean): Promise<void> {
      const from = sessions.get(key);
      if (from !== undefined && from.link.socket === ws) from.lastInboundAt = Date.now();
      if (isBinary) {
        if (!started) {
          rejectConn(ws, 'invalid_frame', 'binary frame before session_start');
          return;
        }
        const expected = pendingBinaryMeta?.samples;
        const buf = data as Buffer;
        if (expected !== undefined && buf.byteLength / 2 !== expected) {
          log.debug(
            { expected, got: buf.byteLength / 2 },
            'audio: pcm sample-count mismatch; using actual',
          );
        }
        pendingBinaryMeta = undefined;
        // Zero-copy Int16Array view over the incoming Buffer. The wire is
        // little-endian PCM16 and every supported host runtime (x86-64, arm64
        // on Linux/macOS) is little-endian, so the byte interpretation
        // matches Int16Array's native order. The consumer (VoiceSession)
        // copies the frame into a session-scoped ring buffer (see M3) before
        // returning to the event loop, so the underlying Buffer's pool may
        // safely be reused on the next tick. Frames MUST be consumed
        // synchronously by `onMicFrame` w.r.t. the buffer view — do not
        // retain `pcm` past the awaited microtask boundary.
        if ((buf.byteLength & 1) !== 0) {
          rejectConn(ws, 'invalid_frame', 'pcm16 binary frame has odd byte length');
          return;
        }
        // `ws` delivers inbound frames as views into a shared pooled buffer
        // whose `byteOffset` is NOT guaranteed 2-byte aligned. A zero-copy
        // `new Int16Array(buf.buffer, byteOffset, …)` throws "start offset
        // should be a multiple of 2" on an odd offset — which would crash the
        // mic-frame handler and silently kill voice input. When the offset is
        // odd, copy the bytes into a fresh aligned buffer; the common
        // (aligned) case stays zero-copy. The consumer copies the frame into
        // its ring buffer either way, so the pooled buffer is safe to reuse.
        let pcm: Int16Array;
        // v8 ignore reason for the branch below: the TRUE (aligned) arm is
        // exercised behaviorally by the "zero-copy PCM16 view preserves
        // little-endian byte order" test. The FALSE (odd-offset) arm depends
        // on `ws`'s internal Receiver buffer-pool state at the moment a
        // frame's payload is sliced (see receiver.js `consume()`), which in
        // turn depends on how the OS/TCP stack chunks a connection's bytes
        // across 'data' events. Investigated two approaches to force it
        // deterministically from a test client: (1) interleaving odd-length
        // text frames with binary frames sent back-to-back with no
        // intervening await, and (2) hand-packing raw masked WS frames (text
        // + binary) into a single `socket.write()` so both land in one read —
        // chosen so the cumulative consumed-byte parity before the binary
        // payload would be odd. Neither reproduced an odd `byteOffset` in
        // this Node/ws version; the payload consistently arrived 0- or
        // even-offset regardless of preceding-frame parity, meaning some
        // other internal `ws` code path (not the generic `consume()` slice
        // this comment assumes) governs the single-read/no-fragmentation
        // case exercised by a unit test. Real-world reachability under
        // sustained multi-session traffic (the scenario this branch
        // documents) is not in question — only its determinism from a
        // black-box WS client. Branch tracking for the WHOLE if/else is
        // suppressed below (rather than just the odd-offset arm) because
        // v8's branch-coverage line-attribution for this construct proved
        // sensitive to exactly where the arm boundary comment sits.
        /* v8 ignore start */
        if ((buf.byteOffset & 1) === 0) {
          pcm = new Int16Array(buf.buffer, buf.byteOffset, buf.byteLength >>> 1);
        } else {
          // A fresh ArrayBuffer is always 0-offset → guaranteed aligned.
          pcm = new Int16Array(buf.byteLength >>> 1);
          new Uint8Array(pcm.buffer).set(buf);
        }
        /* v8 ignore stop */
        // Mic frames are the liveness signal for "the user is at this surface"
        // (spec/07 § Which surface it reaches). A muted or pocketed session
        // still sends them, which is right: the phone is still with them.
        const live = sessions.get(key);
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
          log.error(
            { sessionId: live.id },
            'voice: the microphone is sending only digital silence',
          );
          send(live.link.socket, {
            type: 'audio.error',
            code: 'mic_silent',
            message: micSilentMessage(live.surfaceKind),
            sessionId: live.id,
          });
        }
        // spec/07 § Session modes — in hands-free a provider engine hears nothing
        // until an utterance has been judged addressed (the shared gate).
        const hf = live?.handsFree;
        if (live !== undefined && hf !== undefined) {
          hf.followUp.setSpeaking(live.session.getState() === 'speaking');
        }
        if (live !== undefined && hf !== undefined && modeRequiresAddress(live.session.getMode())) {
          if (hf.gate === undefined) hf.gate = hf.make();
          hf.gate?.feed(pcm).catch((err: Error) => {
            log.warn({ err: err.message }, 'audio: hands-free gate error');
          });
        } else {
          void current()
            ?.onMicFrame(pcm)
            .catch((err: Error) => {
              log.warn({ err: err.message }, 'audio: mic frame error');
            });
        }
        return;
      }
      // Text frame — JSON control envelope.
      let parsed: AudioEvent;
      try {
        parsed = decodeAudio(data as string | Buffer);
      } catch (err) {
        const failure = decodeFailure(err);
        log.warn({ err: (err as Error).message, code: failure.code }, 'audio: decode failed');
        rejectConn(ws, failure.code, failure.message);
        return;
      }
      if (!started) {
        if (parsed.type !== 'audio.session_start') {
          rejectConn(ws, 'invalid_frame', 'first frame must be audio.session_start');
          return;
        }
        const start = parsed as AudioSessionStartEvent;
        declared = { chatId: start.chatId, surfaceKind: start.surfaceKind };
        if (start.sessionId !== urlSessionId) {
          rejectConn(ws, 'invalid_frame', 'sessionId mismatch with URL path');
          return;
        }
        verifying = true;
        try {
          claims = await verifyVoiceToken({
            publicKey: opts.accountPublicKey,
            token: start.token,
            ...(opts.nowMs ? { nowMs: opts.nowMs() } : {}),
          });
        } catch (err) {
          const code: AudioErrorCode =
            err instanceof VoiceTokenError && err.code === 'expired'
              ? 'token_expired'
              : 'auth_failed';
          rejectConn(ws, code, (err as Error).message);
          return;
        } finally {
          verifying = false;
        }
        if (ws.readyState !== ws.OPEN) return;
        if (claims.sessionId !== start.sessionId) {
          rejectConn(ws, 'auth_failed', 'token sessionId mismatch');
          return;
        }
        if (claims.accountId !== start.accountId || claims.surfaceId !== start.surfaceId) {
          rejectConn(ws, 'auth_failed', 'token does not bind to declared identity');
          return;
        }
        // E1-d2: the token is bound to the chatId it was minted for. A
        // session_start declaring a DIFFERENT chatId is rejected — a captured
        // token cannot be repointed at another chat.
        if (claims.chatId !== start.chatId) {
          rejectConn(ws, 'auth_failed', 'token does not bind to declared chatId');
          return;
        }
        // E1-d3: reject a session bound to a non-existent chat at
        // session_start time, BEFORE any audio/STT runs, with a specific
        // session_not_found — not a late generic sdk_error after Whisper has
        // transcribed a full utterance.
        // A `draft:<hostId>` dictation preview (new-chat screen) has no chat yet.
        const isDraftDictation =
          start.role === 'voice-note' && draftDictationHostId(start.chatId) !== null;
        if (!isDraftDictation && !opts.chatExists(start.chatId)) {
          rejectConn(ws, 'session_not_found', `chat not found: ${start.chatId}`);
          return;
        }
        // spec/16: a `device` session must carry the originating deviceId so
        // the turn can be tagged + TTS routed back to it.
        const couplingError = validateDeviceIdCoupling(start);
        if (couplingError !== null) {
          rejectConn(ws, 'invalid_frame', couplingError);
          return;
        }
        if (!replay.consume(claims.jti, claims.exp)) {
          rejectConn(ws, 'token_replayed', 'voice token jti reused');
          return;
        }
        // An app call is a record on the host (`CallRegistry`): it says whether this
        // dial is a new call, a redial of one whose line dropped, or one that is over.
        let callRestored = false;
        let unspoken = '';
        const callSurface = deriveVoiceSurface({
          role: start.role,
          surfaceKind: start.surfaceKind,
          ...(start.mode !== undefined ? { mode: start.mode } : {}),
        });
        if (callSurface === 'call' || callSurface === 'hands-free') {
          const dialled = opts.calls.dial({
            ...(start.callId !== undefined ? { callId: start.callId } : {}),
            ...(start.resumes !== undefined ? { resumes: start.resumes } : {}),
            ...(start.takeOver === true ? { takeOver: true } : {}),
            sessionId: start.sessionId,
            chatId: start.chatId,
            surfaceId: start.surfaceId,
            surfaceKind: String(start.surfaceKind),
          });
          if ('refused' in dialled) {
            log.info(
              { callId: start.callId, resumes: start.resumes },
              `audio: ${dialled.refused}, ending the dial`,
            );
            ws.close(CLOSE_NORMAL, END_BY_AGENT);
            return;
          }
          callId = dialled.record.callId;
          callRestored = dialled.afterRestart;
          unspoken = dialled.unspoken;
          dialledSession = dialled.resume ?? start.sessionId;
          // The session is still here, held (or its old connection not yet noticed
          // gone): this connection is put back on it, with the same provider
          // conversation, hand-offs and pushes.
          const prior = dialled.resume === null ? undefined : callEntry(dialled.resume);
          if (dialled.resume !== null) {
            if (prior === undefined || prior.accountId !== start.accountId) {
              throw new Error(
                `call ${callId} names session ${dialled.resume}, which this host does not hold`,
              );
            }
            if (prior.held !== undefined) delete prior.held;
            else prior.heartbeat?.stop();
            const old = prior.link.socket;
            prior.link.socket = ws;
            if (old !== ws) {
              closedHere.set(old, 'replaced_by_resume');
              old.terminate();
            }
            started = true;
            key = prior.id;
            isAppCall = true;
            prior.lastActivityAt = Date.now();
            prior.lastInboundAt = Date.now();
            // The first state that is not `connecting` is how the device knows the line is back.
            send(ws, { type: 'audio.state', sessionId: prior.id, state: prior.session.getState() });
            prior.heartbeat = startCallHeartbeat(
              prior.id,
              (frame) => send(ws, frame),
              opts.heartbeatIntervalMs,
              Date.now,
              () => runningCost(prior),
            );
            prior.session.setLine(true);
            opts.calls.live(callId, prior.id);
            log.info(
              { sessionId: prior.id, redialSessionId: start.sessionId },
              'audio: call resumed on a new connection',
            );
            return;
          }
        }
        if (sessions.size >= cap) {
          rejectConn(
            ws,
            'concurrency_cap',
            `voice session cap reached (${cap}); try again shortly`,
          );
          return;
        }
        const sessionInit = {
          sessionId: start.sessionId,
          accountId: start.accountId,
          surfaceId: start.surfaceId,
          surfaceKind: start.surfaceKind,
          chatId: start.chatId,
          role: start.role,
          ...(start.deviceId !== undefined ? { deviceId: start.deviceId } : {}),
          ...(start.mode !== undefined ? { mode: start.mode } : {}),
          ...(start.addressWord !== undefined ? { addressWord: start.addressWord } : {}),
          ...(start.followUpSeconds !== undefined
            ? { followUpSeconds: start.followUpSeconds }
            : {}),
          ...(start.turnComplete !== undefined ? { turnComplete: start.turnComplete } : {}),
          ...(start.vadThreshold !== undefined ? { vadThreshold: start.vadThreshold } : {}),
          ...(start.minSpeechMs !== undefined ? { minSpeechMs: start.minSpeechMs } : {}),
          ...(start.callReason !== undefined ? { callReason: start.callReason } : {}),
        };
        // Which surface this session belongs to, then the backend it runs on
        // (spec/07 § Two kinds of call), read live so a settings change takes
        // effect on the NEXT call with no restart.
        const voiceSurface = deriveVoiceSurface({
          role: start.role,
          surfaceKind: start.surfaceKind,
          ...(start.mode !== undefined ? { mode: start.mode } : {}),
        });
        const voiceConfig = opts.getVoiceConfig?.() ?? DEFAULT_VOICE_CONFIG;
        // What this host can run: its own report, or (in-process) the keys it was given.
        const factsFromOpts = (): VoiceHostFacts => {
          const has = (k: (() => string | undefined) | string | undefined): boolean =>
            readKey(k) !== undefined;
          return {
            hostName: 'this host',
            voiceKeys: {
              gemini: has(opts.geminiApiKey),
              openai: has(opts.openaiApiKey),
              groq: true,
              elevenlabs: has(opts.elevenLabsApiKey) || has(opts.elevenlabsApiKey),
              deepgram: has(opts.deepgramApiKey),
              assemblyai: true,
              anthropic: has(opts.anthropicApiKey),
            },
            localEngines: { whisper: true, parakeet: true, kokoro: true },
          };
        };
        // Dictation has no conversation cell: it runs on the engine chosen for
        // this kind of surface (spec/07 § Dictation engines), on the host's own
        // pipeline unless that engine is Deepgram.
        let dictationEngine: DictationEngine | null = null;
        if (voiceSurface === 'dictation') {
          try {
            dictationEngine = dictationEngineFor(voiceConfig.dictation, start.surfaceKind, {
              surfaceId: start.surfaceId,
              deviceDictation: opts.getDeviceDictation?.(),
            });
          } catch (e) {
            rejectConn(ws, 'whisper_unavailable', (e as Error).message);
            return;
          }
        }
        // The account's speech-to-text engine, resolved on this host. Only
        // asked of paths that read speech with it.
        const resolveStt = (): WhisperBackend =>
          opts.resolveSpeechToText
            ? opts.resolveSpeechToText(
                requireKnown(
                  SpeechToTextEngine,
                  voiceConfig.speechToText,
                  'The speech to text engine',
                ),
              )
            : opts.whisper;
        // spec/07 § The voice agent — one setup for every voice agent call.
        const agent = claims.agent ?? opts.getVoiceAgent?.() ?? DEFAULT_VOICE_AGENT;
        const tones = opts.getVoiceTones?.() ?? {};
        // The chosen provider's model, voice, tone and sound, read the same way
        // for every provider from its engine description; each session merges
        // the sound config into its own provider config.
        // The Local voice agent has its own choices (`setups.local`), read by its cascade.
        const setup = hostedAgent(agent)?.setup;
        const tone = toneFor(tones, agent.provider, setupVoice(agent));
        const voiceSetup = {
          config: voiceConfig,
          agent,
          callMode: opts.getCallMode?.() ?? DEFAULT_CALL_MODE,
          ttsBackend: opts.getTtsBackend?.() ?? 'kokoro',
        } as const;
        const backend: VoiceBackend =
          voiceSurface === 'dictation' || voiceSurface === 'announcement'
            ? 'local'
            : voiceBackendFor(voiceSetup.callMode, agent, voiceSurface);
        // spec/07 § Readiness — the same requirements a surface checked when the
        // user engaged with the feature. A host that cannot run it refuses by
        // naming the first thing missing; a spoken alert needs only speech.
        const feature: VoiceFeature =
          voiceSurface === 'announcement'
            ? { feature: 'spoken-alert' }
            : voiceSurface === 'dictation'
              ? { feature: 'dictation', engine: dictationEngine! }
              : { feature: 'call', surface: voiceSurface };
        const gap = gapsFor(feature, voiceSetup, opts.voiceFacts?.() ?? factsFromOpts()).find(
          (g) => g.code !== 'device_not_ready',
        );
        if (gap !== undefined && gap.code !== 'device_not_ready') {
          rejectConn(ws, gap.code, refusalMessage(gap));
          return;
        }
        // A provider the host already knows is out of credits is not dialled: the
        // refusal says so at once, as the provider would, minutes later and
        // with less to say.
        const limited = needsFor(feature, voiceSetup).flatMap((need) => {
          if (need.kind !== 'key') return [];
          const held =
            need.provider === 'gemini' ||
            need.provider === 'openai' ||
            need.provider === 'elevenlabs'
              ? opts.providerLimits?.get(need.provider)
              : undefined;
          return held ? [held] : [];
        })[0];
        if (limited !== undefined) {
          const refusal = limitAudioError(limited);
          rejectConn(ws, 'voice_provider_limit', refusal.message);
          opts.onCallRefused?.({ chatId: start.chatId, message: refusal.message });
          return;
        }
        // A hosted session whose provider side dies ends the surface session
        // too — the surface must stop streaming into a dead engine.
        const onFatal = (message: string): void => {
          const entry = sessions.get(start.sessionId);
          if (entry !== undefined) endHere(entry, CLOSE_BAD_FRAME, closeReason(message));
          else if (link.socket.readyState === link.socket.OPEN) {
            closedHere.set(link.socket, closeReason(message));
            link.socket.close(CLOSE_BAD_FRAME, closeReason(message));
          }
        };
        const sessionLog = log.child({
          sessionId: start.sessionId,
          surface: voiceSurface,
          backend: dictationEngine ?? backend,
        });
        // Everything the session sends goes to the connection it is on now.
        const link = { socket: ws };
        const deviceSink =
          voiceSurface === 'device'
            ? new DeviceAudioSink({
                sendBinary: (pcm) =>
                  link.socket.send(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), {
                    binary: true,
                  }),
              })
            : null;
        const sendBinaryFn = (pcm: Int16Array): void =>
          link.socket.send(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), {
            binary: true,
          });
        const clips = new CallClips(sendBinaryFn);
        const sendAudioFn = (ev: AudioEvent): void => {
          clips.observe(ev);
          if (ev.type === 'audio.error' && onCallOf(ev.code) === 'ends') {
            failures.set(start.sessionId, ev.message);
            // Every provider's out-of-credits refusal is remembered here, whichever session found it.
            if (ev.code === 'voice_provider_limit' && ev.provider !== undefined) {
              opts.providerLimits?.record(
                {
                  provider: ev.provider,
                  ...(ev.resetsAt !== undefined ? { resetsAt: ev.resetsAt } : {}),
                },
                start.chatId,
              );
            }
          }
          // A device's reply audio is paced (DeviceAudioSink), so the events that
          // describe it travel in order with it, and a barge-in drops what waits.
          if (deviceSink !== null) {
            if (ev.type === 'audio.tts_chunk' || ev.type === 'audio.tts_end') {
              deviceSink.event(() => send(link.socket, ev));
              return;
            }
            if (ev.type === 'audio.barge_in') deviceSink.flush();
          }
          if (ev.type === 'audio.state' && ev.state !== 'connecting' && callId !== undefined) {
            opts.calls.live(callId, start.sessionId);
          }
          send(link.socket, ev);
        };
        // A voice device plays 48 kHz (spec/16 § Audio WSS) out of a small buffer:
        // every engine's reply audio goes to it through one paced sink.
        // Hosted engines speak 24 kHz; VoiceSession already makes 48 kHz.
        const hostedSendBinary = (pcm24: Int16Array): void => {
          if (deviceSink !== null) deviceSink.push24(pcm24);
          else sendBinaryFn(pcm24);
        };

        // The VAD comes from the voice component, which an installed host may
        // not have: built up front so a missing one refuses THIS session by
        // name instead of throwing from inside a session constructor.
        const buildVad = (): Vad | null => {
          try {
            return (opts.makeVad ?? ((): Vad => new MockVad()))();
          } catch (err) {
            if (err instanceof VoiceComponentMissingError) {
              rejectConn(ws, 'voice_component_missing', err.message);
              return null;
            }
            throw err;
          }
        };

        // spec/07 § A call to the Manager: a hosted voice on the Manager chat is the manager
        // itself. Fixed for the session from the chat it opened on.
        const hosted =
          voiceSurface !== 'dictation' &&
          (backend === 'gemini' ||
            backend === 'openai' ||
            backend === 'elevenlabs' ||
            backend === 'cascade');
        const managerCall = hosted && isManagerCall(start.chatId);
        if (managerCall && !opts.managerVoice) {
          rejectConn(
            ws,
            'voice_config_not_implemented',
            'a hosted voice call to the Manager needs the manager tools, which this host has not wired',
          );
          return;
        }
        const managerDeps = managerCall ? { manager: opts.managerVoice! } : {};
        // spec/07 § The voice agent and the chat's agent — what every voice agent call is
        // given, whichever provider runs it: the chat link, the instructions and the
        // voice's tone, then the chosen voice and its sound as that provider's config.
        const voiceAgentDeps = (): {
          link: VoiceAgentLink;
          toolbox: VoiceToolbox;
          instructions: string;
          videoSharpness: VideoSharpness;
          tone?: string;
          voice?: string;
          soundConfig: Record<string, unknown>;
        } => {
          if (
            !opts.voiceAgentLink ||
            !opts.getVoiceInstructions ||
            !opts.getVideoSharpness ||
            !opts.voiceToolbox
          ) {
            throw new Error(
              'audio server: a voice agent call needs voiceAgentLink, voiceToolbox, getVoiceInstructions and getVideoSharpness',
            );
          }
          return {
            link: opts.voiceAgentLink,
            toolbox: opts.voiceToolbox,
            instructions: opts.getVoiceInstructions(),
            videoSharpness: opts.getVideoSharpness(),
            ...(tone !== undefined ? { tone } : {}),
            ...(setupVoice(agent) !== undefined ? { voice: setupVoice(agent)! } : {}),
            soundConfig: soundConfig(
              VOICE_AGENT_ENGINES[agent.provider],
              agent.setups[agent.provider].sound,
              tone,
            ),
          };
        };
        // A stored model or voice the provider no longer lists is refused,
        // naming it, never swapped (spec/07 § The voice agent). Checked once
        // the key is known to be here, so a missing key is what is reported.
        const refuseChoice = (): boolean => {
          const chosen = localAgent(agent)?.model;
          // The subscription's models are the table's own: there is no provider list to read.
          const listed =
            chosen?.provider === SUBSCRIPTION_PROVIDER
              ? undefined
              : (chosen?.provider ?? hostedAgent(agent)!.provider);
          const refusal = voiceAgentChoiceRefusal(
            agent,
            // A provider this host does not know has no catalog here; the call is
            // refused when the host has to use it (requireKnown below).
            listed === undefined || !CatalogProvider.isKnown(listed)
              ? undefined
              : opts.getVoiceCatalog?.(listed),
          );
          if (refusal === null) return false;
          rejectConn(ws, `${agent.provider}_unavailable`, refusal);
          return true;
        };

        // spec/16 — a device's session is heard out loud in a room, by whoever is there.
        const device = voiceSurface === 'device' ? opts.deviceVoice?.() : undefined;
        if (
          device !== undefined &&
          backend !== 'openai' &&
          device.profiles().some((p) => p.voiceprint !== undefined)
        ) {
          // Only the OpenAI engine recognises speakers so far. Said, not hidden:
          // on this engine everyone in the room is answered alike.
          sessionLog.warn(
            { sessionId: start.sessionId, backend: backend },
            'voice profiles are not applied on this engine; switch the device to OpenAI to use them',
          );
        }
        // spec/07 § Voice instructions — what follows the voice instructions: on an app, the
        // prompt of the account's owner, who is speaking. (OpenAI adds who is speaking on a
        // device itself, as it recognises them mid-call.)
        const extra: string[] =
          !device && voiceSurface !== 'dictation' && opts.people
            ? [appSpeakerInstruction(opts.people().profiles, opts.people().guestPrompt)]
            : [];
        // One voice agent session on the chosen provider. Also what a provider's
        // session limit opens in place of the one that ended, from the call's
        // `carry`; null when a refusal has already been sent.
        // The Local voice agent: this host's own speech to text, text model and text to speech
        // (cascade.ts), each the engine `setups.local` names. Its text model is named, never swapped.
        const localModelKey = (provider: KeyedLocalProvider): KeySource =>
          ({
            openai: opts.openaiApiKey,
            gemini: opts.geminiApiKey,
            groq: opts.groqApiKey,
            anthropic: opts.anthropicApiKey,
          })[provider];
        const requireClaudeSubscription = (): Omit<ClaudeSubscriptionModelOptions, 'model'> => {
          if (!opts.claudeSubscription) {
            throw new Error(
              'audio server: a Claude subscription voice agent needs claudeSubscription',
            );
          }
          return opts.claudeSubscription;
        };
        const openCascade = (
          init: SessionInit,
          common: ReturnType<typeof voiceAgentDeps> & {
            timeline: VoiceTimeline;
            sendBinary: (pcm: Int16Array) => void;
          },
          extra: string[],
        ): VoiceSessionLike | null => {
          const local = agent.setups.local;
          // Set on a newer build, the setup can name an engine or provider this
          // host does not have: refused, naming it, never swapped for another.
          const sttEngine = requireKnown(
            SpeechToTextEngine,
            local.stt.engine,
            'The speech to text engine',
          );
          const modelProvider = requireKnown(
            LocalModelProvider,
            local.model.provider,
            'The model provider',
          );
          // The price table's entry, when it has one: its reasoning effort. A listed model it does not know runs with the provider's defaults.
          const priced = localModelOf(local);
          if (!opts.ttsFor) throw new Error('audio server: the Local voice agent needs ttsFor');
          const vad = buildVad();
          if (vad === null) return null;
          const stt = opts.resolveSpeechToText ? opts.resolveSpeechToText(sttEngine) : opts.whisper;
          return new CascadeSession(init, {
            logger: sessionLog,
            sendAudio: sendAudioFn,
            sendBinary: hostedSendBinary,
            timeline: common.timeline,
            link: common.link,
            toolbox: common.toolbox,
            instructions: common.instructions,
            ...(common.tone !== undefined ? { tone: common.tone } : {}),
            extra,
            ...(managerCall ? { manager: opts.managerVoice! } : {}),
            makeVad: (): Vad => vad,
            stt,
            sttEngine,
            tts: opts.ttsFor(requireKnownTtsBackend(local.tts.backend)),
            ttsBackend: requireKnownTtsBackend(local.tts.backend),
            ...(local.tts.voice !== undefined ? { voice: local.tts.voice } : {}),
            model:
              modelProvider === SUBSCRIPTION_PROVIDER
                ? claudeSubscriptionModel({
                    model: local.model.id,
                    ...requireClaudeSubscription(),
                  })
                : chatModel({
                    provider: modelProvider,
                    model: local.model.id,
                    reasoningEffort: priced?.reasoningEffort,
                    apiKey: localModelKey(modelProvider),
                    ...(modelProvider === 'anthropic' && opts.anthropicWorkspaceId !== undefined
                      ? { workspaceId: opts.anthropicWorkspaceId }
                      : {}),
                    ...(opts.cascadeFetch ? { fetchImpl: opts.cascadeFetch } : {}),
                  }),
            // Tools are declared in the schema dialect of the model family: Claude's, on the subscription.
            modelProvider: modelProvider === SUBSCRIPTION_PROVIDER ? 'anthropic' : modelProvider,
            modelId: local.model.id,
            ...(modelProvider === SUBSCRIPTION_PROVIDER ? { subscription: true } : {}),
            ...(opts.loadTurnDetector
              ? { turnDetector: optionalTurnDetector(opts.loadTurnDetector, sessionLog) }
              : {}),
            onFatal,
          });
        };
        const openHosted = (init: SessionInit, carry?: CallCarry): VoiceSessionLike | null => {
          if (!opts.makeTimeline) throw new Error('audio server: hosted voice needs makeTimeline');
          const common = {
            timeline: opts.makeTimeline(init),
            logger: sessionLog,
            sendAudio: sendAudioFn,
            sendBinary: hostedSendBinary,
            ...voiceAgentDeps(),
            onFatal,
            onSessionEnded,
            ...(carry ? { carry } : {}),
            ...managerDeps,
          };
          if (backend === 'gemini') {
            return new GeminiLiveSession(init, {
              ...common,
              apiKey: readKey(opts.geminiApiKey)!,
              // refuseChoice() has refused a session with no model.
              model: setup!.model!,
              extra,
              ...(opts.geminiWsCtor ? { wsCtor: opts.geminiWsCtor } : {}),
              ...(opts.geminiWsUrl ? { wsUrl: opts.geminiWsUrl } : {}),
            });
          }
          if (backend === 'cascade') return openCascade(init, common, extra);
          if (
            backend === 'openai' &&
            DIRECT_PROVIDER_SURFACES.includes(init.surfaceKind) &&
            !modeRequiresAddress(init.mode ?? 'call')
          ) {
            // The surface opens the provider session itself; the host mints its secret.
            const { sendBinary: _relayAudio, onSessionEnded: _relayLimit, ...direct } = common;
            return new OpenAIDirectSession(
              init,
              {
                ...direct,
                apiKey: readKey(opts.openaiApiKey)!,
                model: setup!.model!,
                extra,
                ...(opts.openaiFetch ? { fetchImpl: opts.openaiFetch } : {}),
                ...(opts.openaiSecretsUrl ? { secretsUrl: opts.openaiSecretsUrl } : {}),
              },
              carry,
            );
          }
          if (backend === 'openai') {
            return new OpenAIRealtimeSession(init, {
              ...common,
              apiKey: readKey(opts.openaiApiKey)!,
              model: setup!.model!,
              ...(device ? { device } : {}),
              extra,
              ...(opts.openaiWsCtor ? { wsCtor: opts.openaiWsCtor } : {}),
              ...(opts.openaiWsUrl ? { wsUrl: opts.openaiWsUrl } : {}),
            });
          }
          return new ElevenLabsAgentSession(init, {
            ...common,
            apiKey: readKey(opts.elevenLabsApiKey)!,
            agents: opts.elevenLabsAgents!,
            llm: setup!.model!,
            extra,
            ...(opts.elevenLabsWsCtor ? { wsCtor: opts.elevenLabsWsCtor } : {}),
            ...(opts.elevenLabsFetch ? { fetchImpl: opts.elevenLabsFetch } : {}),
            ...(opts.elevenLabsApiBase ? { apiBase: opts.elevenLabsApiBase } : {}),
          });
        };
        // spec/07 § A provider's session limit — the provider ended its session
        // for a reason the call survives (its limit, an idle close, a dropped
        // transport). The call is not over: a new provider session takes its
        // place, starting from the chat as it stands and carrying what the call
        // still owes; the device plays the switch-over sound. Sessions that keep
        // ending at once are a failure, not a limit: that ends the call loudly.
        const onSessionEnded = (carry: CallCarry): void => {
          const entry = callEntry(start.sessionId);
          if (entry === undefined) return;
          const now = Date.now();
          entry.switchTimes = [...entry.switchTimes, now].filter(
            (t) => now - t < RECONNECT_BURST_WINDOW_MS,
          );
          try {
            if (entry.switchTimes.length >= RECONNECT_BURST) {
              throw new Error(
                `the provider ended ${entry.switchTimes.length} sessions within ${RECONNECT_BURST_WINDOW_MS / 1000} seconds`,
              );
            }
            const prior = entry.session;
            const closing = prior.close('provider_session_limit');
            entry.priorEngines.push(prior.engineCosting());
            closing.catch((err: Error) => {
              log.warn(
                { err: err.message, sessionId: start.sessionId },
                'audio: old session close',
              );
            });
            // The ring's reason was told at the start; the carried call is not a new ring.
            const { callReason: _told, ...rest } = sessionInit;
            const next = openHosted(
              { ...rest, chatId: carry.chatId, mode: prior.getMode() },
              carry,
            );
            if (next === null) throw new Error('the new provider session could not be opened');
            entry.session = next;
            next.onSessionStart();
            if (entry.held !== undefined) next.setLine(false);
            log.info(
              {
                sessionId: start.sessionId,
                chatId: carry.chatId,
                switches: entry.priorEngines.length,
              },
              'audio: provider session limit reached, the call went on in a new session',
            );
            sendAudioFn({ type: 'audio.call_switched', sessionId: start.sessionId });
            opts.onProviderSessionSwitched?.({ init: sessionInit, chatId: carry.chatId });
          } catch (err) {
            log.error(
              { err: (err as Error).message, sessionId: start.sessionId },
              'audio: could not carry the call on after its provider session limit',
            );
            const message = `The provider ended the session and the call could not carry on: ${(err as Error).message}`;
            sendAudioFn({
              type: 'audio.error',
              code: 'voice_session_limit',
              message,
              sessionId: start.sessionId,
            });
            onFatal(message);
          }
        };
        // spec/07 § Session modes — the one hands-free gate, for every provider engine:
        // an utterance the VAD cuts is transcribed here, and only an addressed one is
        // handed to the engine (as the words it was a turn of); the rest is reported
        // as heard-but-not-sent and goes no further.
        const followUpWindow = new FollowUpWindow({
          ms: (sessionInit.followUpSeconds ?? 0) * 1000,
          send: (seconds) =>
            sendAudioFn({ type: 'audio.follow_up', sessionId: start.sessionId, seconds }),
        });
        const makeHandsFreeGate = (): HandsFreeGate | null => {
          const vad = buildVad();
          if (vad === null) return null;
          const timeline = opts.makeTimeline!(sessionInit);
          const live = (): ActiveCall | undefined => callEntry(start.sessionId);
          const load = opts.loadTurnDetector;
          try {
            if (load === undefined) {
              throw new Error('this host has no Smart Turn to end an utterance with');
            }
            return new HandsFreeGate({
              vad,
              transcriber: resolveStt(),
              turnDetector: load,
              turnComplete: () => sessionInit.turnComplete,
              vadThreshold: () => sessionInit.vadThreshold,
              minSpeechMs: () => sessionInit.minSpeechMs,
              addressWord: () => sessionInit.addressWord,
              followUp: followUpWindow,
              isSpeaking: () => live()?.session.getState() === 'speaking',
              interrupt: () => live()?.session.interruptReply(),
              hearing: (on) => {
                // Back to listening only when the engine is itself listening: its own state wins otherwise.
                if (!on && live()?.session.getState() !== 'listening') return;
                sendAudioFn({
                  type: 'audio.state',
                  sessionId: start.sessionId,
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
                sendAudioFn({ type: 'audio.transcript_final', sessionId: start.sessionId, text });
                // spec/07 § Permission prompts during voice — a spoken yes / no answers a waiting permission.
                opts.voiceAgentLink?.answerPermission(chatId, text);
                entry.session.injectTranscript(text).catch((err: Error) => {
                  log.warn({ err: err.message }, 'audio: hands-free turn could not be handed on');
                });
              },
              unaddressed: (text) =>
                sendAudioFn({
                  type: 'audio.transcript_final',
                  sessionId: start.sessionId,
                  text,
                  addressed: false,
                }),
              onError: (err) => {
                sessionLog.error(
                  { sessionId: start.sessionId, err: err.message },
                  'audio: hands-free could not transcribe an utterance',
                );
                sendAudioFn({
                  type: 'audio.error',
                  code: 'whisper_unavailable',
                  message: `hands-free could not check what you said: ${err.message}`,
                  sessionId: start.sessionId,
                });
              },
            });
          } catch (err) {
            const message = `hands-free could not start: ${(err as Error).message}`;
            sessionLog.error({ sessionId: start.sessionId }, message);
            sendAudioFn({
              type: 'audio.error',
              code: 'whisper_unavailable',
              message,
              sessionId: start.sessionId,
            });
            return null;
          }
        };
        let session: VoiceSessionLike | undefined;
        let dictation: DictationSession | undefined;
        if (hosted) {
          if (refuseChoice()) return;
          const made = openHosted(sessionInit);
          if (made === null) return;
          session = made;
        } else if (dictationEngine === 'local') {
          // Parakeet on this computer runs in the desktop app and never opens a
          // session here. One that arrives is a surface that cannot run it (a
          // browser) — refused, not answered by this host's engine instead.
          rejectConn(
            ws,
            'whisper_unavailable',
            'Dictation is set to Parakeet on this computer, which only runs in the desktop app. Switch Dictation to another engine in Settings → Dictation.',
          );
          return;
        } else if (dictationEngine === 'host') {
          // Streaming dictation on this host (spec/07 § Dictation engines): a
          // streaming model for the live words, the accurate transcriber once
          // per finished phrase; finished by `audio.dictation_finish`.
          if (!opts.liveRecognizer) {
            rejectConn(
              ws,
              'whisper_unavailable',
              'Dictation is set to On this host, but this host has no streaming speech model (PARAKEET_STREAMING_MODEL_DIR is not set). Switch Dictation to another engine in Settings → Dictation.',
            );
            return;
          }
          dictation = new HostDictationSession(start.sessionId, {
            logger: sessionLog,
            sendAudio: sendAudioFn,
            live: opts.liveRecognizer,
            accurate: opts.whisper,
          });
        } else if (dictationEngine === 'deepgram') {
          // Streaming dictation (spec/07 § Dictation engines): the live words
          // are the transcript, finished by `audio.dictation_finish`.
          let tidyWhisper: WhisperBackend | undefined;
          if (voiceConfig.dictation.tidy) {
            tidyWhisper = resolveStt();
          }
          dictation = new DeepgramDictationSession(start.sessionId, {
            logger: sessionLog,
            apiKey: opts.deepgramApiKey,
            sendAudio: sendAudioFn,
            ...(tidyWhisper ? { tidyWith: tidyWhisper } : {}),
            ...(opts.deepgramWsCtor ? { wsCtor: opts.deepgramWsCtor } : {}),
            ...(opts.deepgramWsUrl ? { wsUrl: opts.deepgramWsUrl } : {}),
          });
        } else if (dictationEngine === 'elevenlabs') {
          dictation = new ElevenLabsDictationSession(start.sessionId, {
            logger: sessionLog,
            apiKey: opts.elevenlabsApiKey,
            sendAudio: sendAudioFn,
            endSession: (message) =>
              ws.close(closeCodeFor('elevenlabs_unavailable'), closeReason(message)),
            ...(opts.elevenlabsWsCtor ? { wsCtor: opts.elevenlabsWsCtor } : {}),
            ...(opts.elevenlabsWsUrl ? { wsUrl: opts.elevenlabsWsUrl } : {}),
          });
        } else {
          // The self-hosted pipeline — and a dictation on Whisper, or a phone
          // on its own recogniser whose dictation-mode preview still needs one.
          // A spoken alert never starts the microphone, so it reads no speech
          // and asks for no engine to do it.
          // A dictation on Groq reads with Groq's hosted Whisper: request/response,
          // so the live words are the recording so far re-read (whisper.ts) and
          // the transcript is the whole clip read once it ends.
          const whisper: WhisperBackend =
            dictationEngine === 'groq'
              ? opts.resolveSpeechToText
                ? opts.resolveSpeechToText('groq')
                : opts.whisper
              : voiceSurface === 'dictation' || voiceSurface === 'announcement'
                ? opts.whisper
                : resolveStt();
          const vad = buildVad();
          if (vad === null) return;
          session = new VoiceSession(sessionInit, {
            vad,
            whisper,
            tts: opts.tts,
            logger: sessionLog,
            sendAudio: sendAudioFn,
            sendBinary: deviceSink ? (pcm) => deviceSink.push48(pcm) : sendBinaryFn,
            submitUserTurn: opts.submitUserTurn,
            ...(opts.getPendingPermission
              ? { getPendingPermission: opts.getPendingPermission }
              : {}),
            ...(opts.resolvePermission ? { resolvePermission: opts.resolvePermission } : {}),
            ...(opts.getTtsVoice ? { getTtsVoice: opts.getTtsVoice } : {}),
          });
        }
        isAppCall = voiceSurface === 'call' || voiceSurface === 'hands-free';
        const connection = {
          id: start.sessionId,
          link,
          lastActivityAt: Date.now(),
          lastInboundAt: Date.now(),
          ...(callId !== undefined ? { callId } : {}),
          surfaceId: start.surfaceId,
          accountId: start.accountId,
          surfaceKind: start.surfaceKind,
          role: start.role,
          ...(deviceSink ? { audioSink: deviceSink } : {}),
          ...(start.surfaceKind === 'device' && start.deviceId !== undefined
            ? { deviceId: start.deviceId }
            : {}),
        };
        let entry: ActiveSession;
        if (dictation !== undefined) {
          dictation.start();
          entry = { kind: 'dictation', dictation, ...connection };
        } else {
          const call = session!;
          call.onSessionStart();
          entry = {
            kind: 'call',
            session: call,
            priorEngines: [],
            switchTimes: [],
            clips,
            ...(isAppCall
              ? { call: { init: sessionInit, startedAt: Date.now(), mic: new MicLevelWatch() } }
              : {}),
            ...(isAppCall && hosted && backend !== 'cascade' && !isDirectSession(call)
              ? { handsFree: { make: makeHandsFreeGate, followUp: followUpWindow } }
              : {}),
            ...connection,
          };
        }
        started = true;
        sessions.set(start.sessionId, entry);
        surfaceIndex.set(start.surfaceId, start.sessionId);
        // spec/07 § A dropped call comes back — every app session carries the
        // heartbeat: a call's surface shows lost contact by it, and the host
        // measures the round trip by its echoes. A voice device's firmware does
        // not echo it. Neither ends a line: only the socket closing does.
        if (start.surfaceKind !== 'device') {
          entry.heartbeat = startCallHeartbeat(
            start.sessionId,
            (frame) => send(link.socket, frame),
            opts.heartbeatIntervalMs,
            Date.now,
            voiceSurface === 'call' && isCall(entry) ? () => runningCost(entry) : undefined,
          );
        }
        if (voiceSurface === 'call' && isCall(entry)) {
          const guarded = entry;
          if (!opts.getCallCostLimits) {
            throw new Error('audio server: a call needs getCallCostLimits');
          }
          guarded.costGuard = startCostGuard({
            cost: () => runningCost(guarded),
            limits: opts.getCallCostLimits,
            warn: (w) =>
              sendAudioFn({ type: 'audio.cost_warning', sessionId: start.sessionId, ...w }),
            say: (text) => guarded.session.pushMessage(text),
            stop: (usd, limitUsd) => {
              const message = costLimitMessage(limitUsd);
              log.warn(
                { sessionId: start.sessionId, usd, limitUsd },
                'audio: the call reached its cost limit, ending it',
              );
              sendAudioFn({
                type: 'audio.error',
                code: 'voice_cost_limit',
                message,
                sessionId: start.sessionId,
              });
              onFatal(message);
            },
          });
        }
        if (isAppCall) opts.onCallStarted?.(sessionInit, callId);
        if (callRestored) {
          opts.onCallRestored?.(start.chatId);
          callEntry(start.sessionId)!.session.pushMessage(hostBackMessage());
        }
        if (unspoken !== '') {
          const carried = callEntry(start.sessionId)!.session.pushMessage(
            continuedMessage(unspoken),
          );
          log.info(
            { sessionId: start.sessionId, chars: unspoken.length, carried },
            'audio: the call moved mid-reply, the new device carries on with the rest',
          );
        }
        // a live device session is announced to every surface. `validateDeviceIdCoupling` above guarantees a
        // `device` session carries a deviceId.
        if (start.surfaceKind === 'device' && start.deviceId !== undefined) {
          opts.onDeviceSession?.(start.deviceId, true);
        }
        log.info(
          {
            sessionId: start.sessionId,
            surfaceKind: start.surfaceKind,
            surfaceId: start.surfaceId,
            chatId: start.chatId,
            active: sessions.size,
          },
          'audio: session started',
        );
        return;
      }
      // Already-authed session — handle subsequent control frames.
      switch (parsed.type) {
        case 'audio.pcm16':
          pendingBinaryMeta = { samples: parsed.samples };
          break;
        case 'audio.video_frame': {
          if (parsed.sessionId !== urlSessionId) {
            rejectConn(ws, 'invalid_frame', 'video frame sessionId mismatch with this session');
            return;
          }
          const target = current();
          if (target !== undefined && takesVideo(target)) target.onVideoFrame(parsed);
          else
            send(ws, {
              type: 'audio.error',
              code: 'video_unsupported',
              message:
                'This voice agent cannot take video. Pick Gemini or an OpenAI model that takes images in Settings → Voice calls.',
              sessionId: urlSessionId,
            });
          break;
        }
        case 'audio.video_state': {
          if (parsed.sessionId !== urlSessionId) {
            rejectConn(ws, 'invalid_frame', 'video state sessionId mismatch with this session');
            return;
          }
          const target = current();
          if (target !== undefined && takesVideo(target)) target.onVideoState(parsed.on);
          break;
        }
        case 'audio.state':
        case 'audio.direct_tool_call':
        case 'audio.direct_transcript':
        case 'audio.direct_usage':
        case 'audio.direct_error': {
          // A call the surface runs with the provider itself reports to the host
          // (spec/07 § Direct provider sessions); a relayed session has nothing to hear.
          if (parsed.sessionId !== urlSessionId) {
            rejectConn(ws, 'invalid_frame', `${parsed.type} sessionId mismatch with this session`);
            return;
          }
          const target = current();
          if (target === undefined || !isDirectSession(target)) {
            send(ws, {
              type: 'audio.error',
              code: 'invalid_frame',
              message: `${parsed.type} is only for a call the surface runs with the provider itself`,
              sessionId: urlSessionId,
            });
            break;
          }
          target.onDirectFrame(parsed);
          if (
            parsed.type === 'audio.state' &&
            parsed.state !== 'connecting' &&
            callId !== undefined
          ) {
            opts.calls.live(callId, urlSessionId);
          }
          break;
        }
        case 'audio.speak': {
          // spec/07 § Speaking with no session open — an `auto-notify` interrupt
          // on a surface that is not in a conversation. No chat turn, no reply
          // path: synthesise it and stream it back.
          if (parsed.sessionId !== urlSessionId) {
            rejectConn(ws, 'invalid_frame', 'speak sessionId mismatch with this session');
            return;
          }
          void callSession('audio.speak')
            ?.speak(parsed.text)
            .catch((err: Error) => {
              log.warn({ err: err.message, sessionId: urlSessionId }, 'audio: speak failed');
            });
          break;
        }
        case 'audio.mode': {
          if (parsed.sessionId !== urlSessionId) {
            rejectConn(ws, 'invalid_frame', 'mode sessionId mismatch with this session');
            return;
          }
          // spec/07 § Session modes — one session, two policies: both modes run
          // on the one voice agent, so the switch is always in place.
          callSession('audio.mode')?.setMode(parsed.mode);
          break;
        }
        case 'audio.session_end': {
          // A voice-NOTE (mode 1) commits on the gesture-end: the press-release
          // (or ⏎ in toggle mode) IS the end-of-utterance, not VAD silence. The
          // surface sends `reason: 'committed'`; flush the buffered utterance
          // through STT + commit exactly one user turn BEFORE closing. A
          // voice-CALL ends with no implicit final turn (the call's utterances
          // were already committed via VAD-end). `reason: 'cancelled'` (Esc /
          // abort) drops without committing.
          // spec/03: the documented payload is `{reason}` — the socket already
          // identifies the session. An explicitly supplied `sessionId` must
          // still name THIS session; a mismatched one is a client bug (or a
          // crossed session) and is refused rather than silently ignored.
          if (parsed.sessionId !== undefined && parsed.sessionId !== urlSessionId) {
            rejectConn(ws, 'invalid_frame', 'session_end sessionId mismatch with this session');
            return;
          }
          const open = sessions.get(key);
          const committed =
            (parsed as { reason?: string }).reason === 'committed' && open?.role === 'voice-note';
          if (committed && open !== undefined && isCall(open)) {
            void open.session
              .finalizeNote()
              .catch((err: Error) => {
                log.warn({ err: err.message }, 'audio: voice-note finalize error');
              })
              .finally(() => {
                closedHere.set(ws, 'surface_finished');
                ws.close();
              });
          } else {
            if (committed) {
              log.warn(
                { sessionId: urlSessionId },
                'audio: a streaming dictation ends with dictation_finish, not a note commit',
              );
            }
            closedHere.set(ws, 'surface_finished');
            ws.close();
          }
          break;
        }
        case 'audio.dictation_finish': {
          if (parsed.sessionId !== urlSessionId) {
            rejectConn(
              ws,
              'invalid_frame',
              'dictation_finish sessionId mismatch with this session',
            );
            return;
          }
          const open = sessions.get(key);
          if (open?.kind !== 'dictation') {
            send(ws, {
              type: 'audio.error',
              code: 'invalid_frame',
              message: 'dictation_finish is only for a dictation on a streaming engine',
              sessionId: urlSessionId,
            });
            break;
          }
          void open.dictation.finish().catch((err: Error) => {
            log.warn(
              { err: err.message, sessionId: urlSessionId },
              'audio: dictation finish failed',
            );
          });
          break;
        }
        case 'audio.heartbeat':
          // The surface's echo: the round trip for the heartbeat it names.
          sessions.get(key)?.heartbeat?.echoed(parsed.n);
          break;
        case 'audio.call_log': {
          // spec/07 § Call logs — the device's own account of the call: why its
          // audio stopped, the line's quality, how long each turn's steps
          // took. Entries may be about an earlier session of the same call
          // (one that dropped); each names its own.
          const live = sessions.get(key);
          // The host is shutting down: the session is gone and so is its log.
          if (live === undefined) break;
          live.callLog = [...(live.callLog ?? []), ...parsed.entries];
          log.info(
            {
              sessionId: urlSessionId,
              surfaceKind: live.surfaceKind,
              entries: parsed.entries,
              ...(parsed.dropped !== undefined ? { dropped: parsed.dropped } : {}),
            },
            'audio: call log',
          );
          break;
        }
        default:
          // Other frames are surface-emitted but unused by the host today.
          break;
      }
    }

    ws.on('close', () => {
      if (!claims) return;
      const active = sessions.get(key);
      if (active === undefined) {
        // Refused after it was dialled (a missing key, the cap): the call has no session coming.
        if (callId !== undefined && !sessions.has(dialledSession!)) {
          opts.calls.sessionEnded(callId, dialledSession!, 'refused');
        }
        return;
      }
      // Not this connection's session any more: a resume took it over.
      if (active.link.socket !== ws) return;
      // A call whose connection dropped is held for its device to resume; one
      // closed on purpose, or any other session, is over.
      // A call run by the surface with the provider has no session here to hold: the
      // provider session went with the connection, and redialling starts from the chat.
      if (
        isCall(active) &&
        active.call !== undefined &&
        active.surfaceKind !== 'device' &&
        !closedHere.has(ws) &&
        !isDirectSession(active.session)
      ) {
        hold(active);
        return;
      }
      finish(active, closedHere.get(ws) ?? 'connection_closed');
    });

    ws.on('error', (err: Error) => {
      log.warn({ err: err.message }, 'audio: ws error');
    });
  }

  // A session whose surface went silent without closing is ended, not left to hold updates.
  const silentAfter = opts.silentSessionMs ?? SILENT_SESSION_MS;
  const silentSweep = setInterval(() => {
    const now = Date.now();
    for (const [, active] of [...sessions]) {
      // A dropped call waiting for its device has its own deadline, and a voice
      // device's firmware neither echoes the heartbeat nor always streams.
      if (active.held !== undefined || active.surfaceKind === 'device') continue;
      const silentMs = now - active.lastInboundAt;
      if (silentMs < silentAfter) continue;
      log.error(
        { sessionId: active.id, role: active.role, surfaceKind: active.surfaceKind, silentMs },
        'audio: session silent with its connection still open; ending it',
      );
      endHere(active, CLOSE_NORMAL, 'silent');
    }
  }, opts.silentSweepMs ?? SILENT_SWEEP_MS);
  silentSweep.unref?.();

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(opts.port, '127.0.0.1', () => resolve());
  });
  log.info({ port: opts.port }, 'audio WSS listening');

  return {
    address(): AddressInfo {
      const addr = http.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('audio: server not listening');
      }
      return addr;
    },
    activeCount(): number {
      return sessions.size;
    },
    phoneCallActive(): boolean {
      for (const [, active] of sessions) {
        if (active.role === 'voice-call' && active.surfaceKind !== 'device') return true;
      }
      return false;
    },
    sessionById(sessionId: string): VoiceSessionLike | undefined {
      return callEntry(sessionId)?.session;
    },
    retargetCall(sessionId: string, chatId: string): void {
      const entry = callEntry(sessionId);
      if (!entry) throw new Error(`no open call ${sessionId} to move`);
      entry.session.setFocus(chatId);
      if (entry.call) entry.call = { ...entry.call, init: { ...entry.call.init, chatId } };
      if (entry.callId !== undefined) opts.calls.chatSwitched(entry.callId, chatId);
      // Builds that predate call records follow the chat by this frame.
      send(entry.link.socket, { type: 'audio.chat_switched', sessionId, chatId });
    },
    closeLine(sessionId: string, reason: string): void {
      const entry = sessions.get(sessionId);
      if (entry !== undefined) {
        endHere(entry, reason === 'transferred' ? CLOSE_BAD_FRAME : CLOSE_NORMAL, reason);
      }
    },
    sessionsOnChat(chatId: string): VoiceSessionLike[] {
      return [...sessions.values()]
        .filter(isCall)
        .map((a) => a.session)
        .filter((sess) => sess.getCurrentChatId() === chatId);
    },
    getSessionState(id: string): SessionState | undefined {
      return callEntry(id)?.session.getState();
    },
    setFocusForSurface(surfaceId: string, chatId: string): void {
      const sid = surfaceIndex.get(surfaceId);
      if (!sid) return;
      callEntry(sid)?.session.setFocus(chatId);
    },
    injectUtterance(surfaceId: string, text: string): boolean {
      const sid = surfaceIndex.get(surfaceId);
      if (!sid) return false;
      const active = callEntry(sid);
      if (!active) return false;
      void active.session.injectTranscript(text).catch((err: Error) => {
        log.warn({ err: err.message, surfaceId }, 'audio: injectUtterance failed');
      });
      return true;
    },
    speakCanned(surfaceId: string, text: string): boolean {
      return speakCannedFor(surfaceId, text);
    },
    interruptOpenCall(text: string): boolean {
      // The surface the user is actually at wins (spec/07 § Which surface it
      // reaches): with a desk session and a phone in a pocket both live, the one
      // that last heard something is the host they are in front of.
      let target: string | undefined;
      let best = -1;
      for (const [, active] of sessions) {
        if (active.role !== 'voice-call' || active.surfaceKind === 'device') continue;
        if (active.held !== undefined) continue;
        if (active.lastActivityAt > best) {
          best = active.lastActivityAt;
          target = active.surfaceId;
        }
      }
      if (target === undefined) return false;
      return speakCannedFor(target, text);
    },
    async playClip(chatId: string, pcm24: Int16Array): Promise<ClipOutcome> {
      const heard = openAppCallsOn(chatId).filter((a) => a.held === undefined);
      const target = heard.sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0];
      if (target === undefined) return 'no_call';
      if (isDirectSession(target.session)) {
        throw new Error(
          'this call runs straight between the surface and OpenAI, so the host cannot put audio into it',
        );
      }
      return (await target.clips.play(pcm24)) ? 'played' : 'cut_off';
    },
    openCallIdsOn(chatId: string): string[] {
      return openAppCallsOn(chatId).map((a) => a.id);
    },
    async endOpenCall(chatId: string, goodbye?: string): Promise<boolean> {
      const targets = openAppCallsOn(chatId);
      if (targets.length === 0) return false;
      for (const active of targets) {
        if (goodbye !== undefined && goodbye.trim() !== '') {
          // A goodbye that cannot be spoken must not leave the line open: the
          // agent asked for the call to end, so it ends either way, loudly.
          await active.session.speak(goodbye).catch((err: Error) => {
            log.warn({ err: err.message, chatId }, 'audio: endOpenCall goodbye failed');
          });
        }
        hangUpByAgent(active);
      }
      return true;
    },
    endSession(sessionId: string): void {
      const active = callEntry(sessionId);
      if (!active) throw new Error(`no open call ${sessionId} to end`);
      hangUpByAgent(active);
    },
    endSessionNow(sessionId: string): void {
      const active = callEntry(sessionId);
      if (!active) throw new Error(`no open call ${sessionId} to end`);
      hangUpByUser(active);
    },
    async close(): Promise<void> {
      clearInterval(silentSweep);
      for (const [, active] of sessions) {
        closedHere.set(active.link.socket, 'host_shutdown');
        try {
          active.link.socket.close();
        } catch {
          /* ignore */
        }
      }
      sessions.clear();
      surfaceIndex.clear();
      // Say goodbye, then drop whatever has not gone: a phone that vanished
      // never answers the close handshake and `wss.close` waits for every client.
      const stragglers = setTimeout(() => {
        for (const client of wss.clients) client.terminate();
        http.closeAllConnections();
      }, AUDIO_CLOSE_GRACE_MS);
      stragglers.unref();
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
      await new Promise<void>((resolve) => {
        http.close(() => resolve());
      });
      clearTimeout(stragglers);
    },
  };
}
