import type { AudioCallLogEvent } from '@patch/wire/audio';
import type { CallHeartbeat } from './call-heartbeat.js';
import type { CostGuard } from './call-cost-guard.js';
import type { FollowUpWindow } from './follow-up.js';
import type { HandsFreeGate } from './hands-free-gate.js';
import type { MicLevelWatch } from './micLevel.js';
import type { SessionInit } from './session.js';
import type { SessionIo } from './sessionIo.js';
import type { CallCarry } from './voiceAgentCall.js';
import type { DictationSession } from './dictation.js';
import type { VoiceSessionLike } from './voice-session-like.js';
import type { EngineCosting } from './voiceCost.js';

/** spec/07 § Session modes: the hands-free gate in front of a provider engine, built when first needed. */
export interface HandsFree {
  make: () => HandsFreeGate | null;
  /** `null` once building it failed: the failure was reported, and the mic still never reaches the engine. */
  gate?: HandsFreeGate | null;
  followUp: FollowUpWindow;
}

interface ActiveConnection {
  /** The session's id on the wire: its frames name it, whichever connection carries them. */
  id: string;
  init: SessionInit;
  io: SessionIo;
  /** Set while the device's line is down and the session waits for it to resume. */
  held?: { since: number };
  /** The call (`CallRegistry`) this session carries, for an app call. */
  callId?: string;
  /** When its surface last showed the user was at it: a mic frame, an utterance, a control frame. */
  lastActivityAt: number;
  /** When its surface last sent anything at all; a silent connection that never closed is over. */
  lastInboundAt: number;
  heartbeat?: CallHeartbeat;
  callLog?: AudioCallLogEvent['entries'];
}

export interface ActiveCall extends ActiveConnection {
  kind: 'call';
  /** The provider session the call is on now; a provider's session limit swaps it. */
  session: VoiceSessionLike;
  /** Opens the provider session that takes over at a session limit; absent for an engine that has no limit. */
  reopen?: (init: SessionInit, carry: CallCarry) => VoiceSessionLike;
  /** What the provider sessions that reached their limit used, oldest first. */
  priorEngines: EngineCosting[];
  /** When the provider ended this call's recent sessions (the reconnect burst guard). */
  switchTimes: number[];
  /** Set for call and hands-free sessions only. */
  call?: {
    startedAt: number;
    /** The check that the user's microphone works; it belongs to the call, so a switch-over never re-arms it. */
    mic: MicLevelWatch;
  };
  costGuard?: CostGuard;
  handsFree?: HandsFree;
}

export interface ActiveDictation extends ActiveConnection {
  kind: 'dictation';
  dictation: DictationSession;
}

export type ActiveSession = ActiveCall | ActiveDictation;

export const isCall = (a: ActiveSession): a is ActiveCall => a.kind === 'call';

/** A phone-side voice call: not a device's session. */
export const isPhoneCall = (a: ActiveSession): boolean =>
  a.init.role === 'voice-call' && a.init.surfaceKind !== 'device';

/** The open sessions, by id and by the surface they are on. */
export class SessionTable {
  private readonly byId = new Map<string, ActiveSession>();
  private readonly bySurface = new Map<string, string>();

  get size(): number {
    return this.byId.size;
  }
  get(id: string): ActiveSession | undefined {
    return this.byId.get(id);
  }
  call(id: string | undefined): ActiveCall | undefined {
    const active = id === undefined ? undefined : this.byId.get(id);
    return active !== undefined && isCall(active) ? active : undefined;
  }
  all(): ActiveSession[] {
    return [...this.byId.values()];
  }
  calls(): ActiveCall[] {
    return this.all().filter(isCall);
  }
  onSurface(surfaceId: string): ActiveCall | undefined {
    return this.call(this.bySurface.get(surfaceId));
  }
  /** The app calls open on a chat: what an agent's call tools act on. */
  appCallsOn(chatId: string): ActiveCall[] {
    return this.calls().filter(
      (a) => isPhoneCall(a) && a.call !== undefined && a.init.chatId === chatId,
    );
  }
  add(active: ActiveSession): void {
    this.byId.set(active.id, active);
    this.bySurface.set(active.init.surfaceId, active.id);
  }
  remove(active: ActiveSession): void {
    this.byId.delete(active.id);
    if (this.bySurface.get(active.init.surfaceId) === active.id) {
      this.bySurface.delete(active.init.surfaceId);
    }
  }
  clear(): void {
    this.byId.clear();
    this.bySurface.clear();
  }
}
