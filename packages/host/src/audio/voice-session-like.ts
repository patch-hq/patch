// Shared narrow interface between the two voice-session implementations
// (group: native voice tier).
//
// `VoiceSession` (session.ts, the fallback tier: Whisper → agent → Kokoro) and
// `GeminiLiveSession` (gemini-live.ts, the native tier: hosted speech-to-speech)
// are otherwise unrelated classes — different backends, different protocols,
// different internal state machines. `audio/server.ts` needs to hold either
// one polymorphically per open WSS connection without caring which tier a
// session is running, so this is the exact surface it calls through. Both
// classes satisfy it structurally; `VoiceSession` additionally declares
// `implements VoiceSessionLike` so a signature drift is caught at compile
// time rather than only at the call site in server.ts.

import type { AudioSessionMode, AudioVideoFrameEvent } from '@patch/wire/audio';
import type { SessionState } from './session.js';
import type { EngineCosting } from './voiceCost.js';
import { VoiceCall } from './voiceCall.js';

/**
 * spec/07 § Keeping voice and text as one conversation — how a fast voice
 * writes its exchanges into the chat's timeline. Bound to one session (its
 * surface kind is already known to whoever built it).
 */
export interface VoiceTimeline {
  /**
   * One spoken turn on `chatId` — the user's or the voice's — as one message in
   * the chat from its first words, grown in place as they stream.
   */
  beginTurn(chatId: string, role: 'user' | 'assistant'): VoiceTurnWriter;
}

export interface VoiceTurnWriter {
  /**
   * The turn's whole text as it stands. The first call with words puts the turn
   * into the chat as one message; every later call (more words, a cut, a
   * provider's correction) changes that same message in place.
   *
   * `unspoken`: for a voice's reply, the words that follow `text` and have not
   * been said (still to be spoken, or never, after a cut). It is carried beside
   * the message for a surface to grey and is never part of what was said.
   */
  set(text: string, unspoken?: string): void;
  /** Nothing more will change: write the last text now. */
  finish(): void;
}

export interface VoiceSessionLike {
  /** First wire event after WS upgrade. */
  onSessionStart(): void;
  /** Feed one mic PCM frame (16 kHz mono). */
  onMicFrame(pcm: Int16Array): Promise<void>;
  /** Surface emitted `chat.focus_change` — re-target the next utterance. */
  setFocus(chatId: string): void;
  /** spec/07 § Session modes — flip the open session's mode. */
  setMode(next: AudioSessionMode): void;
  getMode(): AudioSessionMode;
  getState(): SessionState;
  getCurrentChatId(): string;
  /** Voice-note gesture end (spec/07 ## Voice-input modes — mode 1). */
  finalizeNote(): Promise<boolean>;
  /** DEV/TEST seam: inject a transcribed utterance as if STT had produced it. */
  injectTranscript(text: string): Promise<void>;
  /**
   * spec/07 § Session modes — in hands-free the provider hears no microphone, so the
   * shared gate tells the session the user spoke over its reply: stop the surface
   * playing it, keep what was heard, and cancel the provider's response where the
   * engine has a way to. A session that never runs behind the gate refuses.
   */
  interruptReply(): void;
  /** Synthesise + play `text` with no chat turn behind it. */
  speak(text: string): Promise<void>;
  /** `reason`: why the session ends (`ended`, `ended_by_agent`, `line_lost`, a provider error), for its closing log. */
  close(reason: string): Promise<void>;
  stats(): {
    micFrames: number;
    micSeconds: number;
    vadEvents: number;
    turns: number;
  };
  /** spec/07 § Call cost — what this session's engine used. */
  engineCosting(): EngineCosting;
  /**
   * spec/07 § The voice agent and the chat's agent — something from the chat
   * for the voice agent to speak about (a hand-off's answer, a reply that
   * ended a turn), held until nobody is talking. `handoffSettled`: it settles
   * one of this call's hand-offs. A session with no voice agent (the local
   * tier, dictation) has nobody to tell: there the chat agent's reply is
   * already what the session speaks or writes, so it ignores this.
   * `afterHangup`: what reaches the user in plain words if the call ends before
   * this is said. Returns true when the call takes it to say (spec/09 § Said in
   * a call), false when this session says nothing of it.
   */
  pushMessage(text: string, opts?: { handoffSettled?: boolean; afterHangup?: string }): boolean;
  /**
   * spec/07 § A dropped call comes back — the device's line went quiet
   * (`up: false`) and the session is held for it, or the device is back
   * (`up: true`). While it is down nothing is spoken: what the voice agent
   * has to say waits for the line, so no answer is said to nobody.
   */
  setLine(up: boolean): void;
  /**
   * spec/07 § A call can move between devices — the words of the voice
   * agent's reply the device has not yet said, so the device the call moves to
   * can carry on from there. Empty when nothing is mid-reply, and for a session
   * with no voice agent.
   */
  unspoken(): string;
}

/**
 * What a session that takes video adds (spec/07 § Video on a call): the voice
 * agents on a provider that accepts pictures. Dictation, the Local agent and
 * ElevenLabs are not video sessions: a frame sent to one is refused, loudly.
 */
export interface VideoSession {
  /** One captured frame, handed to the provider as it came. Never kept. */
  onVideoFrame(frame: AudioVideoFrameEvent): void;
  /** The camera or share started or stopped; on stop the provider's copy of the picture goes. */
  onVideoState(on: boolean): void;
}

export function takesVideo(s: VoiceSessionLike): s is VoiceSessionLike & VideoSession {
  return s instanceof VoiceCall && s.takesVideo();
}
