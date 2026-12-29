// What a voice agent engine is given, and what it does for its call
// (voiceCall.ts owns everything else).

import type { SpeakerStamp } from '@patch/wire';
import type { SpeakerGate } from './deviceVoice.js';
import type { Logger } from 'pino';
import type {
  AudioErrorEvent,
  AudioEvent,
  AudioVideoFrameEvent,
  VoiceHandoff,
} from '@patch/wire/audio';
import type { ManagerVoiceTools } from './managerVoice.js';
import type { DirectSurfaceFrame } from './openai-direct.js';
import type { SessionState } from './session.js';
import type { VoiceAgentLink } from './voiceAgent.js';
import type { CallCarry } from './voiceAgentCall.js';
import type { EngineCosting } from './voiceCost.js';
import type { VoiceToolbox } from './voiceTools.js';
import type { VoiceTimeline } from './voice-session-like.js';
import type { Said } from './whoseReply.js';

/** What every engine is given, whatever its provider. */
export interface CallDeps {
  /** Who is speaking on this session (deviceVoice.ts). */
  gate?: SpeakerGate;
  logger: Logger;
  sendAudio: (ev: AudioEvent) => void;
  /** Reply audio to the surface as 24 kHz PCM. Absent when the surface runs the provider session itself. */
  sendBinary?: (pcm: Int16Array) => void;
  /** Say `text` into the call in the host's own voice, for an engine with no `speak`; false when it was cut off. */
  readOut?: (text: string) => Promise<boolean>;
  /** Where this session's spoken exchanges are written into the chat. */
  timeline: VoiceTimeline;
  /** The voice agent's tools the host answers, and the chat's start context. */
  link: VoiceAgentLink;
  /** The MCP servers' tools and the Patch tool groups turned off, for every call. */
  toolbox: VoiceToolbox;
  /** The account's voice instructions (spec/07 § Voice instructions). */
  instructions: string;
  /** How the voice sounds, as the user wrote it; goes in the instructions after them. */
  tone?: string;
  /** What follows the voice instructions: speaking aloud, the owner's prompt. */
  extra?: string[];
  /** Who does the work (spec/07 § The fast voice and the chat's agent). Defaults to `auto`. */
  handoff?: VoiceHandoff;
  /**
   * Set only on a call to the Manager (spec/07 § A call to the Manager): the voice
   * is the manager, with tools to find chats, read their status and send them
   * messages, in place of `pass_to_agent`.
   */
  manager?: ManagerVoiceTools;
  /** The call could not go on: the audio server ends the surface's session. */
  onFatal?: (message: string) => void;
  /**
   * The provider ended this session for a reason the call survives (its session
   * limit, an idle close, a dropped transport). The audio server closes it and
   * starts a new one from the carry (spec/07 § A provider's session limit).
   */
  onSessionEnded?: (carry: CallCarry) => void;
  /** Set when this session carries on a call whose last provider session ended. */
  carry?: CallCarry;
  now?: () => number;
}

/** What asked for a reply, which its tool calls are judged by. */
export interface ReplyFor {
  /** Whether it is the person's (`WhoseReply`), from an engine that knows which reply it is; the call's own reading otherwise. */
  spoken?: Said;
  /** Who said them, from an engine that asks for its replies. */
  asked?: SpeakerStamp | undefined;
}

/** A tool's answer to the voice, and whether the provider should treat it as a failure. */
export interface ToolOutcome {
  result: string;
  isError: boolean;
}

/** What an engine does for its call: the provider's protocol and nothing else. */
export interface EngineAdapter {
  /** Names the engine in the log (`gemini-live: ...`). */
  readonly label: string;
  /** The `audio.error` code the surface shows for this provider's failures. */
  readonly errorCode: AudioErrorEvent['code'];
  /** Connect and set the session up, then `markReady`. Rejects when it cannot. */
  open(): Promise<void>;
  /** The message to fail the call with when `open` rejected. */
  openFailed(err: Error): string;
  /**
   * A mic frame as a send for later (taken synchronously: `pcm` is a caller-owned
   * view). Null when the frame is not wanted.
   */
  takeMic(pcm: Int16Array): (() => void | Promise<void>) | null;
  /** What keeps the provider session open while nothing is sent. Absent: nothing does. */
  keepaliveBeat?(): void;
  /** Add `text` and have the voice agent speak about it. */
  speakAbout(text: string): void;
  /** Nobody is talking and the voice is not mid-reply (the call has already checked it is set up). */
  isIdle(): boolean;
  /** Change the open session's tools; null when taken, or why it cannot be. */
  reloadTools(): string | null;
  /** The shared gate heard the user speak over the reply (hands-free). */
  interruptReply(): void;
  /** Read `text` out and keep it out of the voice's conversation. Absent where the provider has no way to. */
  speak?(text: string): Promise<void>;
  injectTranscript(text: string): Promise<void>;
  /** The call is closing: settle what is held before the replies are made final. */
  settle?(): void;
  /** The call is closed: let go of the provider. */
  close(): void | Promise<void>;
  engineCosting(): EngineCosting;
  vadEvents?(): number;
  /** A state change the engine acts on. */
  stateChanged?(next: SessionState): void;
  onVideoFrame?(frame: AudioVideoFrameEvent): void;
  onVideoState?(on: boolean): void;
  onDirectFrame?(frame: DirectSurfaceFrame): void;
}
