// Voice store — incoming-call request, active session, voice-note overlay.
// Mirrors the web one. NO FALLBACK: empty audioUrl means "session not yet
// established" and the overlay must surface that to the user.

import { callFacts, type IncomingCall } from '@patch/wire/call-controller';
import { SWITCH_NOTICE_MAX_MS } from '@patch/wire/call-bar';
import { create } from 'zustand';
import { pausedClock } from '@patch/wire/audio';
import {
  applyCallRecord,
  heldBy,
  replaceCallSet,
  EMPTY_CALL_SET,
  type CallRecord,
  type CallSet,
  type PauseReason,
} from '@patch/wire/call-model';
import type { AudioSessionStateName, AudioSessionMode, LiveCallCost } from '@patch/wire/audio';
import type { DirectCallStatus } from '@patch/wire/direct-call-runtime';
import type { DirectEngines } from '@patch/wire/direct-call';

/** A direct call's own half of the strip (spec/07 § Direct calls). */
export interface DirectCallBarState {
  engines: DirectEngines;
  status: DirectCallStatus;
}

/**
 * Surface-visible call phase (spec/15 § Voice states). Mirrors the host's
 * `audio.state` frame, plus we own `connecting` locally until the WSS session
 * is live. Drives the call overlay's LISTENING → TRANSCRIBING → THINKING →
 * SPEAKING indicator so the user can SEE where the call is.
 */
type CallPhase = AudioSessionStateName;

export type { IncomingCall };

/** Why a call paused: the button, the headphones coming out, or the silence timeout. */
/** Where a call's audio can go, as Android names it; a headset is a Bluetooth or wired output. */
export interface CallOutput {
  id: string;
  name: string;
  kind: 'earpiece' | 'speaker' | 'bluetooth' | 'wired' | 'other';
}

/** The outputs Android offers the call, and the one it is using (an id from `outputs`). */
export interface CallOutputs {
  outputs: CallOutput[];
  current: string;
  /**
   * The phone's own list, read while the call is let go of Android's call (paused or held):
   * enough to see a headset arrive, not where a live call's audio is. Absent from older builds.
   */
  watching?: boolean;
}

/** Android has said where the live call's audio is (not merely which outputs a paused call could use). */
export function outputsReady(o: CallOutputs | null): o is CallOutputs {
  return o !== null && o.watching !== true;
}

export type { PauseReason };

/** The call this phone holds the line of: the record's view, plus the open attempt's session once there is one. */
export interface ActiveVoiceSession {
  callId: string;
  /** Empty until an attempt has minted its session. */
  sessionId: string;
  chatId: string;
  audioUrl: string;
  startedAt: number;
}

/**
 * `recording` while the mic is live, `sending` while the clip uploads and is
 * transcribed, `done` while the overlay shows the finished transcript (it
 * clears itself after a reading pause, or on its close control).
 */
type VoiceNoteState = 'idle' | 'recording' | 'sending' | 'done';

/**
 * How the current voice note was started (spec/15 § Voice states):
 *  - `hold` — press-and-hold, so RELEASE sends (caption "Release to send").
 *  - `tap`  — tap-to-toggle, so the Send control / a second tap sends. Release
 *             must NOT send (nothing is being held).
 */
export type VoiceNoteMode = 'hold' | 'tap';

interface VoiceState {
  incomingCall: IncomingCall | null;
  activeSession: ActiveVoiceSession | null;
  /** Every call, as the hosts record them (spec/07 § A call is a record). */
  calls: CallSet;
  voiceNoteChatId: string | null;
  voiceNoteState: VoiceNoteState;
  voiceNoteMode: VoiceNoteMode;
  voiceNoteTranscript: string;
  /** Interim words of the note being recorded; empty once it is sent. */
  voiceNotePartial: string;
  /** When the current note's recording began — drives its `0:05` timer. */
  voiceNoteStartedAt: number | null;
  callMuted: boolean;
  callError: string | null;
  /** Live call phase driven by the host `audio.state` frames (+ tts_end → listening). */
  callPhase: CallPhase;
  /**
   * The call moved to this chat and it is not yet ready to hear the user: the strip and the
   * notification say `Switched to <chat>` until then (spec/07 § Switching a call's chat).
   */
  callSwitchedTo: { chatId: string; at: number } | null;
  /**
   * Where Android has the call's audio (spec/07 § The call is a phone call); null
   * until Android has said, and the call is still ringing until then. It belongs
   * to the call's registration with Android, which opens at the press and so
   * outlives the host's record: it is not reset with the rest of the call.
   */
  callOutputs: CallOutputs | null;
  /** An output the call has been asked to move to and Android has not yet answered (or reported on). */
  callOutputPending: string | null;
  /** Live (interim) STT transcript for the in-flight call utterance. */
  /**
   * Mode of the open session (spec/07 § Session modes). `hands-free` is the
   * line left open for plastering a wall or a long drive: it never ends itself
   * on silence, and only an addressed utterance is a turn.
   */
  callMode: AudioSessionMode;
  /**
   * The last thing the mic heard in a hands-free session that was NOT addressed to
   * Patch, so was heard but not sent. Rendered greyed in the transcript, and
   * cleared by the next utterance.
   */
  callUnaddressed: string | null;
  /**
   * The words of the utterance being heard, as the host's streaming recogniser guesses them
   * so far; empty between utterances. Shown by Patch Voice's call screen as the live line.
   */
  callLive: string;
  /**
   * Why the last call on `chatId` could not be carried on, kept after the call is gone so
   * Patch Voice's call screen can still say so. Cleared when the next call starts or the
   * screen dismisses it.
   */
  callProblem: { chatId: string; detail: string } | null;
  setCallProblem(problem: { chatId: string; detail: string } | null): void;
  /** When the hands-free follow-up window closes (ms since the epoch), while it is open (`audio.follow_up`). */
  callFollowUpUntil: number | null;
  /**
   * When the session left `connecting` (the host's first `audio.state`). The
   * call timer counts from here, not from the tap, so time spent connecting
   * never reads as time on the call. Null while connecting.
   */
  callConnectedAt: number | null;
  /**
   * When the line dropped, while the call is redialling it (spec/07 § A
   * dropped call comes back); null otherwise. The bar reads `Reconnecting…`
   * and its timer holds at this moment until the line is back.
   */
  callReconnectingSince: number | null;
  /**
   * The address word the open session was started with, or null when the
   * preferences had not loaded (the host then applies its own default).
   * The hands-free hint names it.
   */
  callAddressWord: string | null;
  /**
   * The hosted engine the open session runs on, named for the call bar
   * (`Gemini Live · heavy`), or null on the local pipeline / config not loaded.
   */
  callEngine: string | null;
  /**
   * Paused (spec/07 § Pause): the voice session is closed — nothing listens and
   * nothing is billed — but the call stays in the chat to resume. Null while
   * live; otherwise why it paused, since headphones going back in resume only a
   * call they paused.
   */
  callPaused: PauseReason | null;
  /** When the current pause began, and how long earlier pauses lasted: the strip's timer stops while paused. */
  callPausedAt: number | null;
  callPausedMs: number;
  /** A call this phone has asked for that the host has not yet told it of: the connecting sound plays from the press. */
  callPlacing: boolean;
  /** Set on a direct call: no voice agent and no session; speech runs on this phone. */
  callDirect: DirectCallBarState | null;
  /** What the call has cost so far, as the host last said; null until it has (spec/07 § Call cost). */
  callCost: LiveCallCost | null;
  /** The camera that is on (spec/07 § Video on a call); null while video is off, which is how every call starts. */
  callVideo: { facing: 'front' | 'back' } | null;
  /** The last spend warning the host raised (spec/07 § Spend guards). */
  callCostWarning: { usd: number; passedUsd?: number; endsAtUsd?: number } | null;

  setIncoming(call: IncomingCall | null): void;
  /** A host's record of a call changed. */
  applyCallRecord(record: CallRecord, surfaceId: string | null): void;
  /** Every call, on connect. */
  setCallSet(records: CallRecord[], surfaceId: string | null): void;
  /** The call is over here already; the host's say-so will follow. */
  markCallEnded(callId: string, surfaceId: string | null): void;
  setCallReconnecting(on: boolean): void;
  setCallCost(cost: LiveCallCost): void;
  setCallVideo(video: { facing: 'front' | 'back' } | null): void;
  setCallCostWarning(w: { usd: number; passedUsd?: number; endsAtUsd?: number }): void;
  /**
   * The open session got its real id and audio URL: swap them in WITHOUT
   * resetting what the user has done since the bar came up (mute, phase).
   */
  upgradeActive(session: ActiveVoiceSession): void;
  startVoiceNote(chatId: string, mode: VoiceNoteMode): void;
  setVoiceNoteState(s: VoiceNoteState): void;
  setVoiceNoteTranscript(t: string): void;
  setVoiceNotePartial(t: string): void;
  endVoiceNote(): void;
  setMuted(m: boolean): void;
  setError(msg: string | null): void;
  setCallPhase(p: CallPhase): void;
  /** The chat the call moved to can hear the user now: the switch notice goes. */
  clearCallSwitchedTo(): void;
  setCallOutputs(outputs: CallOutputs | null): void;
  setCallOutputPending(id: string | null): void;
  setCallMode(t: AudioSessionMode): void;
  setCallUnaddressed(t: string | null): void;
  setCallLive(t: string): void;
  setCallFollowUp(until: number | null): void;
  setCallAddressWord(w: string | null): void;
  setCallEngine(e: string | null): void;
  setCallDirect(d: DirectCallBarState | null): void;
  setCallPlacing(placing: boolean): void;
  setDirectStatus(status: DirectCallStatus): void;
}

/** What a call starts with, whatever the last one left. */
const PER_CALL = {
  callMuted: false,
  callError: null,
  callPhase: 'connecting' as CallPhase,
  callSwitchedTo: null,
  callUnaddressed: null,
  callLive: '',
  callFollowUpUntil: null,
  callConnectedAt: null,
  callReconnectingSince: null,
  callPaused: null,
  callPausedAt: null,
  callPausedMs: 0,
  callVideo: null,
  callCostWarning: null,
};

/**
 * This phone's view of the call it holds the line of: derived from the records,
 * so a record that moves, pauses or ends the call changes the strip with it.
 * The setup the user asked for (mode, direct engines) is kept until the call is gone.
 */
function viewOf(st: VoiceState, calls: CallSet, surfaceId: string | null): Partial<VoiceState> {
  const held = surfaceId === null ? undefined : heldBy(calls, surfaceId)[0];
  const prev = st.activeSession;
  if (held === undefined) {
    return prev === null
      ? { calls }
      : {
          calls,
          activeSession: null,
          ...PER_CALL,
          callDirect: null,
          callCost: null,
          callPlacing: false,
        };
  }
  const fresh = prev?.callId !== held.callId;
  const base = fresh ? { ...st, ...PER_CALL } : st;
  const facts = callFacts(held, base.callReconnectingSince !== null);
  const { paused } = facts;
  return {
    calls,
    callPlacing: false,
    activeSession: {
      callId: held.callId,
      sessionId: fresh ? '' : prev.sessionId,
      chatId: held.chatId,
      audioUrl: fresh ? '' : prev.audioUrl,
      startedAt: held.startedAt,
    },
    ...(fresh ? { ...PER_CALL, callProblem: null } : {}),
    callPhase: facts.connecting ? 'connecting' : base.callPhase,
    callSwitchedTo:
      !fresh && prev.chatId !== held.chatId
        ? { chatId: held.chatId, at: Date.now() }
        : base.callSwitchedTo,
    callReconnectingSince: facts.reconnecting ? (base.callReconnectingSince ?? Date.now()) : null,
    callPaused: paused,
    ...(paused !== null ? { callFollowUpUntil: null } : {}),
    ...(paused === base.callPaused
      ? {}
      : (({ pausedAt, pausedMs }) => ({ callPausedAt: pausedAt, callPausedMs: pausedMs }))(
          pausedClock(
            { pausedAt: base.callPausedAt, pausedMs: base.callPausedMs },
            paused !== null,
            Date.now(),
          ),
        )),
  };
}

export { callUpOnChat, remoteCallsOf } from '@patch/wire/call-model';

/**
 * The switch notice is bounded: whatever the new chat does, it goes after
 * `SWITCH_NOTICE_MAX_MS`, so a call that never says it is ready cannot wear it forever.
 */
let expiring: object | null = null;
function expireSwitchNotice(): void {
  const notice = useVoiceStore.getState().callSwitchedTo;
  if (notice === null || notice === expiring) return;
  expiring = notice;
  setTimeout(() => {
    if (useVoiceStore.getState().callSwitchedTo === notice) {
      useVoiceStore.getState().clearCallSwitchedTo();
    }
  }, SWITCH_NOTICE_MAX_MS);
}

export const useVoiceStore = create<VoiceState>((set) => ({
  incomingCall: null,
  activeSession: null,
  calls: EMPTY_CALL_SET,
  voiceNoteChatId: null,
  voiceNoteState: 'idle',
  voiceNoteMode: 'tap',
  voiceNoteTranscript: '',
  voiceNotePartial: '',
  voiceNoteStartedAt: null,
  callMuted: false,
  callError: null,
  callPhase: 'connecting',
  callSwitchedTo: null,
  callOutputs: null,
  callOutputPending: null,
  callMode: 'call',
  callUnaddressed: null,
  callLive: '',
  callProblem: null,
  callFollowUpUntil: null,
  callConnectedAt: null,
  callReconnectingSince: null,
  callAddressWord: null,
  callEngine: null,
  callPaused: null,
  callPausedAt: null,
  callPausedMs: 0,
  callDirect: null,
  callPlacing: false,
  callCost: null,
  callVideo: null,
  callCostWarning: null,
  setIncoming(call) {
    set({ incomingCall: call });
  },
  applyCallRecord(record, surfaceId) {
    set((st) => {
      const view = viewOf(st, applyCallRecord(st.calls, record), surfaceId);
      // A start this phone asked for that the host ended before it began is not pending any more.
      const refused =
        record.state === 'ended' && record.surfaceId === surfaceId && st.activeSession === null;
      return refused ? { ...view, callPlacing: false } : view;
    });
    expireSwitchNotice();
  },
  setCallSet(records, surfaceId) {
    set((st) => viewOf(st, replaceCallSet(st.calls, records), surfaceId));
  },
  markCallEnded(callId, surfaceId) {
    set((st) => {
      const record = st.calls.calls[callId];
      if (record === undefined) return {};
      return viewOf(
        st,
        applyCallRecord(st.calls, { ...record, state: 'ended', rev: record.rev + 1 }),
        surfaceId,
      );
    });
  },
  setCallReconnecting(on) {
    set((st) => ({
      callReconnectingSince: on ? (st.callReconnectingSince ?? Date.now()) : null,
    }));
  },
  setCallVideo(video) {
    set({ callVideo: video });
  },
  setCallCostWarning(w) {
    set((st) => ({
      // The shut-off notice stays once given; a later multiple does not wipe it.
      callCostWarning: {
        ...w,
        ...(w.endsAtUsd === undefined && st.callCostWarning?.endsAtUsd !== undefined
          ? { endsAtUsd: st.callCostWarning.endsAtUsd }
          : {}),
      },
    }));
  },
  setCallCost(cost) {
    set((st) =>
      st.callCost?.usd === cost.usd && st.callCost.estimate === cost.estimate
        ? {}
        : { callCost: cost },
    );
  },
  upgradeActive(session) {
    set({ activeSession: session });
  },
  setError(msg) {
    set({ callError: msg });
  },
  setCallOutputs(outputs) {
    set({ callOutputs: outputs, callOutputPending: null });
  },
  setCallOutputPending(id) {
    set({ callOutputPending: id });
  },
  clearCallSwitchedTo() {
    set((st) => (st.callSwitchedTo === null ? {} : { callSwitchedTo: null }));
  },
  setCallPhase(p) {
    set((st) => ({
      callPhase: p,
      // An agent call's voice answers the move, then listens again: that is when it is ready. A
      // direct call is ready when its line is up (`clearCallSwitchedTo`), not on a phase.
      ...(st.callDirect === null && p === 'listening' && st.callPhase !== 'listening'
        ? { callSwitchedTo: null }
        : {}),
      callConnectedAt:
        p !== 'connecting' && st.callConnectedAt === null ? Date.now() : st.callConnectedAt,
    }));
  },
  startVoiceNote(chatId, mode) {
    set({
      voiceNoteChatId: chatId,
      voiceNoteState: 'recording',
      voiceNoteMode: mode,
      voiceNoteTranscript: '',
      voiceNotePartial: '',
      voiceNoteStartedAt: Date.now(),
    });
  },
  setVoiceNoteState(s) {
    set({ voiceNoteState: s });
  },
  setVoiceNoteTranscript(t) {
    set({ voiceNoteTranscript: t });
  },
  setVoiceNotePartial(t) {
    set({ voiceNotePartial: t });
  },
  endVoiceNote() {
    set({
      voiceNoteChatId: null,
      voiceNoteState: 'idle',
      voiceNoteTranscript: '',
      voiceNotePartial: '',
      voiceNoteStartedAt: null,
    });
  },
  setMuted(m) {
    set({ callMuted: m });
  },
  setCallMode(t) {
    set({ callMode: t, callUnaddressed: null, callFollowUpUntil: null });
  },
  setCallUnaddressed(t) {
    set({ callUnaddressed: t });
  },
  setCallProblem(problem) {
    set({ callProblem: problem });
  },
  setCallLive(t) {
    set({ callLive: t });
  },
  setCallFollowUp(until) {
    set({ callFollowUpUntil: until });
  },
  setCallAddressWord(w) {
    set({ callAddressWord: w });
  },
  setCallEngine(e) {
    set({ callEngine: e });
  },
  setCallDirect(d) {
    set({ callDirect: d });
  },
  setCallPlacing(placing) {
    set({ callPlacing: placing });
  },
  setDirectStatus(status) {
    set((st) => (st.callDirect ? { callDirect: { ...st.callDirect, status } } : {}));
  },
}));
