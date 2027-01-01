// What a surface does about the calls it is told of (spec/07 § A call is a
// record), the same on web and phone: a platform supplies only its audio, its
// store and its sounds.

import type { LiveCallCost } from './audio.js';
import type { CallRequest } from './call-command.js';
import { CallLine, type CallLineClock } from './call-line.js';
import type { SurfaceFailure } from './audio-errors.js';
import {
  heldBy,
  remoteCallsOf,
  ringingFor,
  takesCallFrom,
  type CallRecord,
  type CallSet,
  type PauseReason,
} from './call-model.js';

/** The audio of one surface, which owns the line (the mic, the engines, the attempts and backoff). */
export interface CallDriver {
  /**
   * The call the line is on, from the moment `dial` is called until it is hung
   * up; null with none. A direct call's line says the chat it is on.
   */
  line(): { callId: string; chatId?: string } | null;
  /** Open the line for the call: a new one, a redial after a drop, or a resume after a pause or a host restart. */
  dial(record: CallRecord): void;
  /** Stop the line and say nothing about it: the call is over, paused or someone else's now. */
  hangUp(): void;
  /**
   * Tell the host again that this surface is running the direct call's line: the
   * host marked it lost (it restarted, or lost sight of this surface) while the
   * line here carried on.
   */
  reannounce(): void;
  /**
   * The direct call's record is on another chat now (spec/07 § Switching a call's
   * chat): carry the line on there, as if that chat had been opened.
   */
  follow(record: CallRecord): void;
}

export type CallAction =
  | { kind: 'dial'; record: CallRecord }
  | { kind: 'hangUp' }
  | { kind: 'reannounce' }
  | { kind: 'follow'; record: CallRecord };

/** The line is wanted while its call is held by this surface and not paused. */
const wanted = (r: CallRecord): boolean => r.state !== 'paused' && r.state !== 'ringing';

export function reconcile(
  set: CallSet,
  surfaceId: string,
  line: { callId: string; chatId?: string } | null,
): CallAction[] {
  const mine = heldBy(set, surfaceId).filter(wanted);
  if (line !== null) {
    // A call that ended, was moved, was paused, or is not in the set at all: its line is not wanted.
    const held = mine.find((r) => r.callId === line.callId);
    if (held === undefined) return [{ kind: 'hangUp' }];
    if (held.kind !== 'direct') return [];
    // An agent call's session moves with it on the host; a direct call's line is here, so it follows.
    const follow: CallAction[] =
      line.chatId !== undefined && line.chatId !== held.chatId
        ? [{ kind: 'follow', record: held }]
        : [];
    // A direct call's line runs on this surface, so only it can say the line is up again. An
    // agent call's line is its audio socket, which redials by itself.
    return held.state === 'lost' ? [...follow, { kind: 'reannounce' }] : follow;
  }
  return mine.slice(0, 1).map((record) => ({ kind: 'dial', record }));
}

/**
 * Whether the voice agent call this surface holds has just gone to another chat with its line up
 * throughout, as between two chats on one host. A redial plays its own sound when it is up, and a
 * direct call's line plays one as it follows; here nothing else would say the call moved.
 */
export function movedInPlace(prev: CallSet, next: CallSet, surfaceId: string | null): boolean {
  if (surfaceId === null) return false;
  const now = heldBy(next, surfaceId)[0];
  const was = now === undefined ? undefined : prev.calls[now.callId];
  return (
    now?.kind === 'agent' &&
    now.state === 'live' &&
    was?.state === 'live' &&
    was.surfaceId === surfaceId &&
    was.sessionId === now.sessionId &&
    was.chatId !== now.chatId
  );
}

/** Applies `reconcile` to a driver each time the set changes. */
export class CallController {
  constructor(
    private readonly driver: CallDriver,
    private readonly surfaceId: () => string,
  ) {}

  update(set: CallSet): void {
    for (const action of reconcile(set, this.surfaceId(), this.driver.line())) {
      if (action.kind === 'dial') this.driver.dial(action.record);
      else if (action.kind === 'reannounce') this.driver.reannounce();
      else if (action.kind === 'follow') this.driver.follow(action.record);
      else this.driver.hangUp();
    }
  }
}

/** The facts of a call that follow its record, whatever shape a surface keeps its view in. */
export function callFacts(
  held: CallRecord,
  reconnecting: boolean,
): { connecting: boolean; reconnecting: boolean; paused: PauseReason | null } {
  return {
    connecting: held.state === 'connecting',
    reconnecting: held.state === 'lost' || (reconnecting && held.state !== 'live'),
    paused: held.state === 'paused' ? (held.pauseReason ?? 'button') : null,
  };
}

/** A call ringing on this surface, for it to answer or decline. */
export interface IncomingCall {
  callId: string;
  chatId: string;
  message: string | undefined;
  receivedAt: number;
  /** Answer it on its own in hands-free instead of ringing (spec/07 § Agent-initiated voice). */
  autoAnswer?: boolean;
}

/** What a surface's voice store gives the shared logic. */
export interface CallStore {
  calls: CallSet;
  incomingCall: IncomingCall | null;
  setIncoming(call: IncomingCall | null): void;
  applyCallRecord(record: CallRecord, surfaceId: string | null): void;
  setCallSet(records: CallRecord[], surfaceId: string | null): void;
  markCallEnded(callId: string, surfaceId: string | null): void;
  /** The call this surface asked for will not be its: it stops waiting. */
  callRefused(): void;
}

export interface CallSurfaceOptions {
  surfaceId(): string | null;
  surfaceKind(): string | null;
  store(): CallStore;
  commands: {
    request(request: CallRequest): void;
    /** Take back a start that has not been answered yet: it is not sent again. */
    withdrawStart(): void;
  };
}

/** This surface's place among the calls: the one it holds, what rings for it, what it asks of the host. */
export class CallSurface {
  private readonly declined = new Set<string>();
  /** The ringing call this surface has answered, until the records say who has it. */
  private answering: string | null = null;
  /** The last start was given up before its record came: a host that opens the call after all is told to end it. */
  private gaveUp = false;

  constructor(private readonly o: CallSurfaceOptions) {}

  id(): string | null {
    return this.o.surfaceId();
  }

  /** The call this surface holds the line of. */
  held(): CallRecord | undefined {
    const me = this.id();
    return me === null ? undefined : heldBy(this.o.store().calls, me)[0];
  }

  /** Stop waiting for the call being placed: the user hung up, or nothing took it in time. */
  giveUpStart(): void {
    this.gaveUp = true;
    this.o.commands.withdrawStart();
    this.o.store().callRefused();
  }

  /** Whether `record` is the call this surface gave up on, come late; its host is told to end it. */
  private cameLate(record: CallRecord): boolean {
    if (!this.gaveUp || record.state !== 'connecting' || record.surfaceId !== this.id()) {
      return false;
    }
    this.gaveUp = false;
    this.request({ op: 'end', callId: record.callId });
    return true;
  }

  request(request: CallRequest): void {
    if (request.op !== 'end') this.gaveUp = false;
    this.o.commands.request(request);
    if (request.op !== 'accept' || request.callId === undefined) return;
    this.answering = request.callId;
    const known = this.o.store().calls.calls[request.callId];
    if (known !== undefined) this.settleAnswer(known);
  }

  /** Two devices can answer one ring and the host gives it to the first, so the other stops waiting. Null: the call is over. */
  private settleAnswer(record: CallRecord | null): void {
    if (record?.state === 'ringing') return;
    this.answering = null;
    if (record === null || record.state === 'ended' || record.surfaceId !== this.id()) {
      this.o.store().callRefused();
    }
  }

  /**
   * Carry a live call on to `chatId` on this surface (spec/07 § A call stays on its chat): the one
   * this surface holds, else one another surface holds. False when there is no such call, or it is
   * on `chatId` already or paused (a paused call holds no line to move), and nothing was asked.
   */
  switchTo(chatId: string): boolean {
    const me = this.id();
    if (me === null) return false;
    const set = this.o.store().calls;
    const held = this.held();
    const call = held ?? remoteCallsOf(set, me)[0];
    if (call === undefined || call.chatId === chatId || call.state === 'paused') return false;
    this.request({ op: 'move', callId: call.callId, chatId });
    return true;
  }

  /** End the call this surface holds: asked of the host, and over here at once. */
  endHeld(): void {
    const held = this.held();
    if (held === undefined) return;
    this.request({ op: 'end', callId: held.callId });
    this.o.store().markCallEnded(held.callId, this.id());
  }

  /**
   * Pause the call this surface holds: asked of the host, and paused here at once, so the line
   * (microphone and voice) closes on the press rather than when the host answers, and nothing said
   * meanwhile is heard. The host's own record of the pause carries the same rev and changes nothing.
   * False when there is none to pause.
   */
  pause(reason: PauseReason): boolean {
    const held = this.held();
    if (held === undefined || held.state === 'paused') return false;
    this.request({ op: 'pause', callId: held.callId, pauseReason: reason });
    const { lostAt: _l, readFrom: _r, ...rest } = held;
    this.o
      .store()
      .applyCallRecord(
        { ...rest, state: 'paused', pauseReason: reason, sessionId: null, rev: held.rev + 1 },
        this.id(),
      );
    return true;
  }

  /** Ask the host to resume the call this surface holds, if it is paused. */
  resume(): void {
    const held = this.held();
    if (held?.state === 'paused') this.request({ op: 'resume', callId: held.callId });
  }

  /** A host's record or set of records: applied, and the ringing view brought up to date. */
  apply(event: { records: CallRecord[] } | { record: CallRecord }): {
    /** The record takes the call this surface holds away from it. */
    lostCall: boolean;
    /** A call has just started ringing for this surface. */
    rang: boolean;
  } {
    const store = this.o.store();
    const me = this.id();
    if ('records' in event) {
      store.setCallSet(
        event.records.filter((r) => !this.cameLate(r)),
        me,
      );
      if (this.answering !== null) {
        this.settleAnswer(event.records.find((r) => r.callId === this.answering) ?? null);
      }
      return { lostCall: false, rang: this.syncIncoming() };
    }
    if (this.cameLate(event.record)) return { lostCall: false, rang: false };
    const lostCall = me !== null && takesCallFrom(store.calls, event.record, me);
    store.applyCallRecord(event.record, me);
    if (event.record.callId === this.answering) this.settleAnswer(event.record);
    return { lostCall, rang: this.syncIncoming() };
  }

  /** Make the incoming call this surface's view of the records: the first that rings for it and is not declined here. */
  private syncIncoming(): boolean {
    const { calls, incomingCall, setIncoming } = this.o.store();
    for (const id of this.declined) if (calls.calls[id] === undefined) this.declined.delete(id);
    const kind = this.o.surfaceKind();
    const ring =
      kind === null ? undefined : ringingFor(calls, kind).find((r) => !this.declined.has(r.callId));
    if (ring?.callId === incomingCall?.callId) return false;
    setIncoming(
      ring === undefined
        ? null
        : {
            callId: ring.callId,
            chatId: ring.chatId,
            message: ring.message,
            receivedAt: Date.now(),
            ...(ring.autoAnswer === true ? { autoAnswer: true } : {}),
          },
    );
    return ring !== undefined;
  }

  /**
   * Decline the ringing call: it stops ringing on every device and the host tells the calling
   * agent (spec/09 § `patch_call`). An `end` on a ringing call is a decline, which hosts
   * that predate it also end.
   */
  decline(callId: string): void {
    this.declined.add(callId);
    this.request({ op: 'end', callId });
    this.syncIncoming();
  }
}

export interface QuietPauseOptions {
  clock: CallLineClock;
  /** The setting: minutes of silence before the call pauses; 0 is off. */
  minutes(): number;
  /** Whether silence counts: a call is open, not paused, and not hands-free (left open on purpose). */
  counts(): boolean;
  /** A reply still playing is not silence. */
  speaking(): boolean;
  pause(): void;
}

/** Pause when quiet (spec/07 § Pause), on the call's own clock: a quiet call is usually on a locked phone or in a hidden tab. */
export class QuietPause {
  private timer: unknown = null;

  constructor(private readonly o: QuietPauseOptions) {}

  clear(): void {
    if (this.timer !== null) this.o.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  heard(): void {
    this.clear();
    const minutes = this.o.minutes();
    if (minutes === 0 || !this.o.counts()) return;
    this.timer = this.o.clock.setTimeout(() => {
      this.timer = null;
      if (this.o.speaking()) this.heard();
      else this.o.pause();
    }, minutes * 60_000);
  }
}

/** A sound the line asks the surface to play. */
export type LineSound = 'connected' | 'reconnected' | 'ended' | 'failed';

/** What an agent call's line needs of the surface it runs on. */
export interface AgentLineOptions {
  clock: CallLineClock;
  surface: CallSurface;
  quiet: QuietPause;
  store(): {
    setCallReconnecting(on: boolean): void;
    setCallPhase(phase: 'connecting'): void;
    setCallCost(cost: LiveCallCost): void;
  };
  /** The chat the call is on now: the voice agent may have switched it since the call began. */
  chatNow(): string | undefined;
  /** Open this attempt's session. `reason` is given on the first dial only. */
  open(line: CallLine, attempt: number, chatId: string, reason: string | undefined): void;
  close(attempt: number): void;
  send: ConstructorParameters<typeof CallLine>[0]['send'];
  sound(name: LineSound): void;
  /** The line dropped and is being resumed: the dead attempt's session goes. */
  lineDown(): void;
  /** The call failed, loudly: say why, and end or pause it. */
  failed(reason: SurfaceFailure): void;
}

/** The line for an agent call: `CallLine` runs attempts, redials and the resume window; this is what a surface does at each step. */
export function startAgentLine(
  record: CallRecord,
  first: { callReason?: string; onLive?: () => void },
  o: AgentLineOptions,
): CallLine {
  let reason = first.callReason;
  let onLive = first.onLive;
  const line: CallLine = new CallLine(
    {
      dial: (attempt, resumes) => {
        // Never repeated on a redial: the voice already opened with it.
        o.open(line, attempt, o.chatNow() ?? record.chatId, resumes === null ? reason : undefined);
        reason = undefined;
      },
      hangUp: o.close,
      send: o.send,
      phase: (next, prev, why) => {
        const store = o.store();
        if (next === 'live') {
          store.setCallReconnecting(false);
          o.sound(prev === 'reconnecting' ? 'reconnected' : 'connected');
          o.quiet.heard();
          onLive?.();
          onLive = undefined;
        } else if (next === 'reconnecting') {
          store.setCallReconnecting(true);
          o.lineDown();
          store.setCallPhase('connecting');
        } else if (next === 'ended') {
          // The resume window ran out: the call ends, and never starts another by itself.
          o.sound('ended');
          o.surface.endHeld();
        } else {
          o.failed(why as SurfaceFailure);
          o.sound('failed');
        }
      },
      moving: () => {
        o.lineDown();
        o.store().setCallPhase('connecting');
      },
      contact: (heard) => {
        o.store().setCallReconnecting(!heard);
        if (heard) o.sound('reconnected');
      },
      cost: (cost) => o.store().setCallCost(cost),
    },
    o.clock,
  );
  line.start();
  return line;
}
