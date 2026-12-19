// voiceStore — surface-side voice UX state (spec/07 ## Voice-input modes).
//
// Three modes, one capsule overlay vocabulary:
//   1. voice-note (single turn)  — PTT hold OR Superwhisper-style toggle.
//   2. voice-call (persistent)   — bidirectional, like a phone call.
//   3. focus-follow (chat header)— special case of #2 scoped to a chat.
//
// Plus the agent-initiated incoming-call banner (spec/14 ## Manager
// incoming-call UX) and the mid-voice permission prompt (spec/07 ## Permission
// prompts during voice).
//
// The store owns the live UI state; the audio plane itself lives in
// lib/audioSession.ts (the host-side STT/TTS pipeline is E1). The store
// holds an opaque handle to the live AudioSession so the overlays can mute /
// end / read its sessionId without importing the audio module.

import { callFacts, type IncomingCall } from '@patch/wire/call-controller';
import { pausedClock } from '@patch/wire/audio';
import {
  applyCallRecord,
  callOnChat,
  EMPTY_CALL_SET,
  heldBy,
  replaceCallSet,
  type CallRecord,
  type CallSet,
  type PauseReason,
} from '@patch/wire/call-model';
import { SWITCH_NOTICE_MAX_MS } from '@patch/wire/call-bar';
import { create } from 'zustand';
import type { AudioSession } from '../lib/audioSession.js';
import type {
  AudioSessionMode,
  AudioSessionStateName,
  LiveCallCost,
  VideoSource,
} from '@patch/wire/audio';
import type { DirectCallStatus } from '@patch/wire/direct-call-runtime';
import type { DirectEngines } from '@patch/wire/direct-call';

/** A direct call's own half of the bar (spec/07 § Direct calls). */
export interface DirectCallBarState {
  engines: DirectEngines;
  status: DirectCallStatus;
}

export type { IncomingCall };

/** What this surface wants of the call it is about to be told of: nothing else about it is its to choose. */
export interface CallIntent {
  mode: AudioSessionMode;
  direct?: { engines: DirectEngines };
  /** The camera to open once the line is up. */
  video?: 'camera';
}

/** Which gesture started the voice-note overlay. */
export type VoiceNoteGesture = 'ptt' | 'toggle';

/** Voice-note overlay state (mode 1). Null when no note is in flight. */
export interface VoiceNoteState {
  /** Target chat the utterance commits to. */
  chatId: string;
  gesture: VoiceNoteGesture;
  /** Live STT transcript (italic, updates as the user speaks). */
  transcript: string;
  /** Smoothed input level 0..1 for the waveform visualiser. */
  level: number;
  /** True until the first audio frame has arrived: the mic is opening and nothing said yet is heard. */
  starting: boolean;
  /** True once the user has released/⏎ and we're committing the turn. */
  sending: boolean;
  /**
   * Text already typed into the composer the note was started from (spec/07
   * § 1. Voice note). It leads the committed turn and the transcript is appended
   * to it. Empty for every note started somewhere with no composer — a sidebar
   * row, the hotkeys, the menu bar.
   */
  prefix: string;
}

/** Speaker attribution for the call overlay's last-spoken line. */
export type Speaker = 'YOU' | 'MANAGER' | 'KITCHEN' | string;

/** Voice-call overlay state (modes 2 & 3). Null when not on a call. */
export interface VoiceCallState {
  /** Target chat (focus-follow updates this mid-call). */
  chatId: string;
  startedAt: number;
  muted: boolean;
  /** Last spoken line + who said it (YOU while listening, agent while speaking). */
  lastLine: string;
  speaker: Speaker;
  /** True while the agent's TTS is playing (drives the green ripple). */
  agentSpeaking: boolean;
  /** Live partial transcript of the user's current utterance. */
  transcript: string;
  level: number;
  /**
   * Session mode (spec/07 § Session modes) — `call`, `waiting`, or the
   * locked-phone `working`.
   */
  mode: AudioSessionMode;
  /**
   * The last thing the mic heard in an address-gated session that was NOT
   * addressed to Patch, so was heard but not sent. Rendered greyed, and cleared by the next
   * utterance — it exists to show the mic is alive and to say why nothing
   * happened, not to accumulate a log of the room.
   */
  unaddressed: string | null;
  /**
   * When the hands-free follow-up window closes (ms since the epoch), while it is
   * open: Patch has finished speaking and an utterance needs no address word until
   * then. The host opens it (`audio.follow_up`); the bar counts down to it.
   */
  followUpUntil: number | null;
  /**
   * Live turn-cycle phase, driven by the host's `audio.state` frames. The
   * hands-free bar reads it to say what the line is doing right now
   * (listening / transcribing / thinking / speaking) instead of looking dead
   * between utterances (spec/07 § Session modes).
   */
  phase: AudioSessionStateName;
  /**
   * The line dropped and the call is redialling (spec/07 § A dropped call comes
   * back): the bar reads `Reconnecting…` and the reconnecting sound plays.
   */
  reconnecting: boolean;
  /**
   * Paused (spec/07 § Pause): the voice session is closed — nothing listens and
   * nothing is billed — but the call stays on the bar to resume on the same chat.
   * Null while the call is live; otherwise why it paused, since a call paused by
   * the headphones coming out resumes when they go back in and the others only
   * from the button.
   */
  paused: PauseReason | null;
  /** When the current pause began, and how long earlier pauses lasted: the bar's timer stops while paused. */
  pausedAt: number | null;
  pausedMs: number;
  /** Set on a direct call: no voice agent, speech runs on this device. */
  direct: DirectCallBarState | null;
  /** What the call has cost so far, as the host last said; null until it has said (spec/07 § Call cost). */
  cost: LiveCallCost | null;
  /** The camera or share that is on (spec/07 § Video on a call); null while video is off, which is how every call starts. */
  video: CallVideo | null;
  /** The last spend warning the host raised (spec/07 § Spend guards), shown on the bar. */
  costWarning: CostWarning | null;
  /**
   * The call moved to this chat and it is not yet ready to hear the user: the bar says
   * `Switched to <chat>` until then (spec/07 § Switching a call's chat).
   */
  switchedTo?: { chatId: string; at: number } | null;
}

/** Video that is on: what is being sent, and the stream the self-preview shows. */
export interface CallVideo {
  source: VideoSource;
  /** Which camera, for a camera source. */
  facing: 'user' | 'environment';
  stream: MediaStream;
}

/** A spend warning on the call bar. */
export interface CostWarning {
  usd: number;
  /** The warning amount's multiple the cost passed, if it passed one. */
  passedUsd?: number;
  /** The cost the call is about to end at, once the voice has said so. */
  endsAtUsd?: number;
}

/** Mid-voice permission prompt (spec/07 ## Permission prompts during voice). */
export interface VoicePermission {
  requestId: string;
  chatId: string;
  /** Human-readable summary of what's being requested. */
  summary: string;
}

interface VoiceState {
  incomingCall: IncomingCall | null;
  note: VoiceNoteState | null;
  /**
   * Text a note OWES BACK to a composer: what was typed before the note was
   * started, for a note that then failed or was cancelled (spec/07 § 1. Voice
   * note). The composer for `chatId` takes it back into its input and clears
   * this.
   *
   * NO FALLBACK: starting a note lifts the typed text out of the composer and
   * into the pending turn, so a note that never delivers has to hand it back or
   * the words are simply gone — which is the bug this whole path exists to fix.
   * It lives in the store rather than being passed back through a callback
   * because the composer that owed it is usually NOT the composer that gets it:
   * the new-chat composer unmounts on the navigation into the chat it created.
   */
  composerRestore: { chatId: string; text: string } | null;
  call: VoiceCallState | null;
  permission: VoicePermission | null;
  /** Opaque handle to the live audio session (set by the gesture handlers). */
  session: AudioSession | null;
  /**
   * Physical voice devices (HA Voice PE) currently mid-session, keyed by
   * deviceId → user-given name ("kitchen"). Driven by `device.session` wire
   * events (`16-voice-device.md`). Backs the Speakers-row pill in the sidebar.
   */
  activeDevices: Record<string, string>;
  /** Every call, as the hosts last said (spec/07 § A call is a record). `call` above is this surface's own, drawn from it. */
  calls: CallSet;
  /** What this surface asked of the call it has started and not yet been told of. */
  intent: CallIntent | null;

  setIncoming(call: IncomingCall | null): void;
  setSession(session: AudioSession | null): void;

  // --- voice-note (mode 1) ---
  startNote(chatId: string, gesture: VoiceNoteGesture, prefix?: string): void;
  /** Promote an in-flight PTT note to a sustained toggle session (tap gesture). */
  setNoteGesture(gesture: VoiceNoteGesture): void;
  setNoteTranscript(text: string): void;
  setNoteListening(): void;
  /** The first audio frame has arrived: the note is now listening. */
  setNoteListening(): void;
  setNoteLevel(level: number): void;
  setNoteSending(sending: boolean): void;
  endNote(): void;
  /** Hand `text` back to `chatId`'s composer (a note failed/was cancelled). */
  restoreComposerText(chatId: string, text: string): void;
  /** The composer has taken the owed text back — drop it. */
  clearComposerRestore(): void;

  // --- voice-call (modes 2 & 3) ---
  setIntent(intent: CallIntent | null): void;
  /** A host's record of a call changed. */
  applyCallRecord(record: CallRecord, surfaceId: string | null): void;
  /** A host's whole set of calls, on connect. */
  setCallSet(records: CallRecord[], surfaceId: string | null): void;
  /** The call is over here already; the host's say-so will follow. */
  markCallEnded(callId: string, surfaceId: string | null): void;
  setDirectStatus(status: DirectCallStatus): void;
  setCallMode(mode: AudioSessionMode): void;
  setCallUnaddressed(text: string | null): void;
  setCallFollowUp(until: number | null): void;
  setCallPhase(phase: AudioSessionStateName): void;
  /** The chat the call moved to can hear the user now: the switch notice goes. */
  clearSwitchedTo(): void;
  setCallReconnecting(reconnecting: boolean): void;
  setCallCost(cost: LiveCallCost): void;
  setCallVideo(video: CallVideo | null): void;
  setCostWarning(warning: CostWarning): void;
  setCallMuted(muted: boolean): void;
  setCallLine(speaker: Speaker, line: string): void;
  setCallSpeaking(speaking: boolean): void;
  setCallTranscript(text: string): void;
  setCallLevel(level: number): void;

  // --- permission-during-voice ---
  setPermission(p: VoicePermission | null): void;

  /** Apply a `device.session` event: add on active, remove on end. */
  setDeviceSession(deviceId: string, name: string, active: boolean): void;
}

/**
 * This surface's call, drawn from the record set: the fields a record owns (the
 * chat, when it began, whether it is paused, whether its line is up) follow it,
 * and the rest (the mic, what was said, the cost) are this surface's own and are
 * kept for as long as the call is held here.
 */
function viewOf(
  s: Pick<VoiceState, 'call' | 'intent'>,
  calls: CallSet,
  surfaceId: string | null,
): Pick<VoiceState, 'calls' | 'call' | 'intent'> {
  const held = surfaceId === null ? undefined : heldBy(calls, surfaceId)[0];
  if (held === undefined) return { calls, call: null, intent: s.call === null ? s.intent : null };
  const base = s.call ?? newCall(held, s.intent ?? { mode: 'call' });
  const facts = callFacts(held, base.reconnecting);
  const { paused } = facts;
  const call: VoiceCallState = {
    ...base,
    chatId: held.chatId,
    startedAt: held.startedAt,
    phase: facts.connecting ? 'connecting' : base.phase,
    reconnecting: facts.reconnecting,
    paused,
    switchedTo:
      s.call !== null && s.call.chatId !== held.chatId
        ? { chatId: held.chatId, at: Date.now() }
        : (base.switchedTo ?? null),
    ...(paused !== null ? { followUpUntil: null } : {}),
    ...(paused === base.paused ? {} : pausedClock(base, paused !== null, Date.now())),
  };
  return { calls, call, intent: null };
}

function newCall(held: CallRecord, intent: CallIntent): VoiceCallState {
  return {
    chatId: held.chatId,
    startedAt: held.startedAt,
    muted: false,
    lastLine: '',
    speaker: 'YOU',
    agentSpeaking: false,
    transcript: '',
    level: 0,
    mode: intent.mode,
    unaddressed: null,
    followUpUntil: null,
    phase: 'connecting',
    reconnecting: false,
    paused: null,
    pausedAt: null,
    pausedMs: 0,
    cost: intent.direct ? { usd: 0, estimate: false } : null,
    video: null,
    costWarning: null,
    switchedTo: null,
    direct: intent.direct
      ? {
          engines: intent.direct.engines,
          status: { line: 'listening', workingSince: null, failure: null, pending: 0 },
        }
      : null,
  };
}

export { callUpOnChat, remoteCallsOf } from '@patch/wire/call-model';

export function remoteCallOnChat(
  calls: CallSet,
  chatId: string,
  surfaceId: string | null,
): CallRecord | undefined {
  const there = callOnChat(calls, chatId);
  return there !== undefined && there.surfaceId !== surfaceId ? there : undefined;
}

export type { PauseReason };

/**
 * The switch notice is bounded: whatever the new chat does, it goes after
 * `SWITCH_NOTICE_MAX_MS`, so a call that never says it is ready cannot wear it forever.
 */
let expiring: object | null = null;
function expireSwitchNotice(): void {
  const notice = useVoiceStore.getState().call?.switchedTo;
  if (!notice || notice === expiring) return;
  expiring = notice;
  setTimeout(() => {
    if (useVoiceStore.getState().call?.switchedTo === notice) {
      useVoiceStore.getState().clearSwitchedTo();
    }
  }, SWITCH_NOTICE_MAX_MS);
}

export const useVoiceStore = create<VoiceState>((set) => ({
  incomingCall: null,
  note: null,
  composerRestore: null,
  call: null,
  permission: null,
  session: null,
  activeDevices: {},
  calls: EMPTY_CALL_SET,
  intent: null,

  setIncoming(call) {
    set({ incomingCall: call });
  },
  setSession(session) {
    set({ session });
  },

  startNote(chatId, gesture, prefix = '') {
    set({
      note: { chatId, gesture, transcript: '', level: 0, starting: true, sending: false, prefix },
    });
  },
  setNoteGesture(gesture) {
    set((s) => (s.note ? { note: { ...s.note, gesture } } : {}));
  },
  setNoteTranscript(text) {
    set((s) => (s.note ? { note: { ...s.note, transcript: text } } : {}));
  },
  setNoteListening() {
    set((s) => (s.note ? { note: { ...s.note, starting: false } } : {}));
  },
  setNoteLevel(level) {
    set((s) => (s.note ? { note: { ...s.note, level } } : {}));
  },
  setNoteSending(sending) {
    set((s) => (s.note ? { note: { ...s.note, sending } } : {}));
  },
  endNote() {
    // Deliberately leaves `composerRestore` alone: the failure paths set the
    // owed text and THEN end the note (in a `finally`), so clearing it here
    // would throw the user's words away at the last moment.
    set({ note: null });
  },
  restoreComposerText(chatId, text) {
    if (text.length === 0) return; // nothing was typed; nothing is owed
    set({ composerRestore: { chatId, text } });
  },
  clearComposerRestore() {
    set({ composerRestore: null });
  },

  setIntent(intent) {
    set({ intent });
  },
  applyCallRecord(record, surfaceId) {
    set((s) => {
      const view = viewOf(s, applyCallRecord(s.calls, record), surfaceId);
      // A start this surface asked for that the host ended before it began is not pending any more.
      const refused =
        record.state === 'ended' && record.surfaceId === surfaceId && view.call === null;
      return refused ? { ...view, intent: null } : view;
    });
    expireSwitchNotice();
  },
  setCallSet(records, surfaceId) {
    set((s) => viewOf(s, replaceCallSet(s.calls, records), surfaceId));
  },
  markCallEnded(callId, surfaceId) {
    set((s) => {
      const record = s.calls.calls[callId];
      if (record === undefined) return {};
      const ended = { ...record, state: 'ended' as const, rev: record.rev + 1 };
      return viewOf(s, applyCallRecord(s.calls, ended), surfaceId);
    });
  },
  setDirectStatus(status) {
    set((s) =>
      s.call?.direct ? { call: { ...s.call, direct: { ...s.call.direct, status } } } : {},
    );
  },
  setCallMode(mode) {
    set((s) => (s.call ? { call: { ...s.call, mode } } : {}));
  },
  setCallUnaddressed(text) {
    set((s) => (s.call ? { call: { ...s.call, unaddressed: text } } : {}));
  },
  setCallFollowUp(until) {
    set((s) => (s.call ? { call: { ...s.call, followUpUntil: until } } : {}));
  },
  setCallPhase(phase) {
    set((s) => {
      if (!s.call) return {};
      // An agent call's voice answers the move, then listens again: that is when it is ready. A
      // direct call is ready when its line is up (`clearSwitchedTo`), not on a phase.
      const ready = s.call.direct === null && phase === 'listening' && s.call.phase !== 'listening';
      return { call: { ...s.call, phase, ...(ready ? { switchedTo: null } : {}) } };
    });
  },
  clearSwitchedTo() {
    set((s) => (s.call?.switchedTo ? { call: { ...s.call, switchedTo: null } } : {}));
  },
  setCallReconnecting(reconnecting) {
    set((s) => (s.call ? { call: { ...s.call, reconnecting } } : {}));
  },
  setCallCost(cost) {
    set((s) =>
      s.call && (s.call.cost?.usd !== cost.usd || s.call.cost.estimate !== cost.estimate)
        ? { call: { ...s.call, cost } }
        : {},
    );
  },
  setCallVideo(video) {
    set((s) => (s.call ? { call: { ...s.call, video } } : {}));
  },
  setCostWarning(warning) {
    set((s) =>
      s.call
        ? {
            call: {
              ...s.call,
              // The shut-off notice stays once given; a later multiple does not wipe it.
              costWarning: {
                ...warning,
                endsAtUsd: warning.endsAtUsd ?? s.call.costWarning?.endsAtUsd,
              },
            },
          }
        : {},
    );
  },
  setCallMuted(muted) {
    set((s) => (s.call ? { call: { ...s.call, muted } } : {}));
  },
  setCallLine(speaker, line) {
    set((s) => (s.call ? { call: { ...s.call, speaker, lastLine: line } } : {}));
  },
  setCallSpeaking(speaking) {
    set((s) => (s.call ? { call: { ...s.call, agentSpeaking: speaking } } : {}));
  },
  setCallTranscript(text) {
    set((s) => (s.call ? { call: { ...s.call, transcript: text } } : {}));
  },
  setCallLevel(level) {
    set((s) => (s.call ? { call: { ...s.call, level } } : {}));
  },
  setPermission(p) {
    set({ permission: p });
  },

  setDeviceSession(deviceId, name, active) {
    set((state) => {
      const next = { ...state.activeDevices };
      if (active) {
        next[deviceId] = name;
      } else {
        delete next[deviceId];
      }
      return { activeDevices: next };
    });
  },
}));
