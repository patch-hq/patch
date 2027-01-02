import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import {
  CALL_RING_MS,
  canTransition,
  type CallCommandEvent,
  type CallKind,
  type CallRecord,
  type CallState,
  type WireEvent,
} from '@patch/wire';
import { CALL_RESUME_WINDOW_MS } from '@patch/wire/audio';
import type { CallStore } from './callStore.js';

/** The audio sessions that carry agent calls; the registry closes and asks after them, and never holds them. */
export interface CallLines {
  /** Close the session now, for `reason`. Its close is not reported back as the call ending. */
  close(sessionId: string, reason: string): void;
  /** Whether the host still holds the session, so a redial can resume it. */
  has(sessionId: string): boolean;
  /** The words of the session's reply its device has not yet said. */
  unspoken(sessionId: string): string;
}

export interface CallRegistryOptions {
  store: Pick<CallStore, 'load' | 'save'>;
  logger: Logger;
  emit: (event: WireEvent) => void;
  lines: CallLines;
  /** Each announced change, with the record as it was (absent for a new call) and as it is now. */
  changed?: (prev: CallRecord | undefined, next: CallRecord) => void;
  resumeWindowMs?: number;
  ringMs?: number;
  now?: () => number;
  newId?: () => string;
}

/** A surface dialling a session in. */
export interface Dial {
  /** The call it is dialling, or the session an older build last held; neither: a new call. */
  callId?: string;
  resumes?: string;
  sessionId: string;
  chatId: string;
  surfaceId: string;
  surfaceKind: string;
  /** An older build's way of asking to move the call on the chat here. */
  takeOver?: boolean;
}

export type Dialled =
  | {
      record: CallRecord;
      /** The held session this dial takes over; null: a new session is opened. */
      resume: string | null;
      /** The host restarted since the call was last held: the chat is told it carried on. */
      afterRestart: boolean;
      /** The words the device the call moved from had still to say: this one carries on with them. */
      unspoken: string;
      /** The call came here from another host: its voice says where it is now. */
      arrived: boolean;
    }
  | { refused: string };

/**
 * Every call this host holds, one record each (spec/07 § A call is a record). It
 * applies the commands surfaces send, keeps the record in step with what the audio
 * sessions and surfaces report, and emits a record on each change. A call whose
 * line is lost waits one resume window for its holder to redial.
 */
export class CallRegistry {
  private readonly records = new Map<string, CallRecord>();
  private readonly deadlines = new Map<string, NodeJS.Timeout>();
  private readonly restored = new Set<string>();
  /** Calls reloaded from a previous run, for as long as they stay open: their chat already had `Call started`. */
  private readonly fromLastRun = new Set<string>();
  /** What a call's line had still to say when it moved or paused, until the next line takes it up. */
  private readonly unspoken = new Map<string, string>();
  /** Calls taken from another host whose holder has not dialled here yet. */
  private readonly arrived = new Set<string>();
  /** Where each direct call's holder would carry on reading, as it last said. */
  private readonly readings = new Map<string, { seq: number; offset: number }>();
  private readonly windowMs: number;
  private readonly ringMs: number;

  constructor(private readonly o: CallRegistryOptions) {
    this.windowMs = o.resumeWindowMs ?? CALL_RESUME_WINDOW_MS;
    this.ringMs = o.ringMs ?? CALL_RING_MS;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  /** Reload the calls a previous run held: each has lost its line, and gets one window to be redialled. */
  restore(): void {
    for (const record of this.o.store.load()) {
      if (record.state === 'ringing' || record.state === 'ended') continue;
      this.records.set(record.callId, record);
      this.restored.add(record.callId);
      this.fromLastRun.add(record.callId);
      this.change(
        record,
        record.state === 'paused' ? 'paused' : 'lost',
        {
          lostAt: record.lostAt ?? this.now(),
        },
        false,
      );
    }
    this.o.store.save([...this.records.values()]);
  }

  snapshot(): CallRecord[] {
    return [...this.records.values()];
  }

  get(callId: string): CallRecord | undefined {
    return this.records.get(callId);
  }

  /** Whether an open call was reloaded from a previous run of the host, rather than started in this one. */
  fromPreviousRun(callId: string): boolean {
    return this.fromLastRun.has(callId);
  }

  /** The direct call on a chat (connecting, live, waiting out a lost line, or paused), by its call id: the one `patch_switch_call` moves. */
  directCallOn(chatId: string): string | undefined {
    return this.snapshot().find(
      (r) =>
        r.kind === 'direct' &&
        r.chatId === chatId &&
        (r.state === 'connecting' ||
          r.state === 'live' ||
          r.state === 'lost' ||
          r.state === 'paused'),
    )?.callId;
  }

  /**
   * The agent hangs up a call on a chat that no audio session here carries: a direct call, whose line
   * is on its device, or one still ringing. False when there is none.
   */
  endByAgent(chatId: string): boolean {
    const record = this.onChat(chatId);
    if (record === undefined || (record.kind !== 'direct' && record.state !== 'ringing')) {
      return false;
    }
    this.end(record.callId, 'ended_by_agent');
    return true;
  }

  private onChat(chatId: string): CallRecord | undefined {
    return this.snapshot().find((r) => r.chatId === chatId);
  }

  /** One change: the record becomes `state` with `extra`, is kept, and is announced unless it is a quiet reload. */
  private change(
    record: CallRecord,
    state: CallState,
    extra: Partial<CallRecord> = {},
    announce = true,
  ): CallRecord {
    if (state !== record.state && !canTransition(record.state, state)) {
      throw new Error(`call ${record.callId}: ${record.state} cannot become ${state}`);
    }
    const {
      lostAt: _l,
      pauseReason: _p,
      message: _m,
      autoAnswer: _a,
      endReason: _e,
      readFrom: _r,
      ...stripped
    } = record;
    const next: CallRecord = {
      ...(state === record.state ? record : stripped),
      ...extra,
      state,
      rev: record.rev + 1,
    };
    clearTimeout(this.deadlines.get(record.callId));
    this.deadlines.delete(record.callId);
    if (state === 'ended') {
      this.forget(record.callId);
    } else {
      this.records.set(record.callId, next);
      if (state === 'lost') this.armDeadline(next);
    }
    if (announce) {
      this.o.store.save(this.snapshot());
      this.o.emit({ type: 'call.record', record: next });
      this.o.changed?.(record, next);
    }
    return next;
  }

  private armDeadline(record: CallRecord): void {
    const wait = Math.max(0, (record.lostAt ?? this.now()) + this.windowMs - this.now());
    const timer = setTimeout(
      () =>
        this.end(record.callId, this.restored.has(record.callId) ? 'host_restarted' : 'line_lost'),
      wait,
    );
    timer.unref();
    this.deadlines.set(record.callId, timer);
    this.o.logger.warn(
      { callId: record.callId, windowMs: wait },
      'calls: line lost, waiting for its holder to redial',
    );
  }

  /** The call is over: tell everyone, and close its session if one is open. */
  end(callId: string, reason: string): void {
    const record = this.records.get(callId);
    if (record === undefined) return;
    this.change(record, 'ended', { endReason: reason });
    if (record.sessionId !== null) this.o.lines.close(record.sessionId, reason);
  }

  /** A surface asked for something; commands that cannot apply are refused loudly and change nothing. */
  command(cmd: CallCommandEvent): void {
    try {
      this.apply(cmd);
    } catch (err) {
      this.o.logger.error(
        { err: (err as Error).message, op: cmd.op, callId: cmd.callId, chatId: cmd.chatId },
        'calls: command refused',
      );
    }
  }

  private apply(cmd: CallCommandEvent): void {
    if (cmd.op === 'start') return this.start(cmd);
    const record = cmd.callId === undefined ? undefined : this.records.get(cmd.callId);
    // A command for a call that is already over has nothing left to do.
    if (record === undefined) return;
    switch (cmd.op) {
      case 'end':
        // Ending a call that is still ringing is declining it (spec/09 § `patch_call`).
        return this.end(record.callId, record.state === 'ringing' ? 'declined' : 'ended_by_user');
      case 'move':
        return this.hold(record, cmd);
      case 'accept':
        if (record.state === 'ringing') this.hold(record, cmd);
        return;
      case 'pause':
        if (cmd.pauseReason === undefined) throw new Error('pause needs a pauseReason');
        this.change(record, 'paused', { sessionId: null, pauseReason: cmd.pauseReason });
        this.letGo(record, 'paused');
        return;
      case 'resume':
        if (record.state === 'paused') this.change(record, 'connecting', { sessionId: null });
        return;
    }
  }

  private surfaceOf(cmd: CallCommandEvent): { surfaceId: string; surfaceKind: string } {
    if (cmd.surfaceId === undefined || cmd.surfaceKind === undefined) {
      throw new Error(`${cmd.op} needs the sending surface`);
    }
    return { surfaceId: cmd.surfaceId, surfaceKind: cmd.surfaceKind };
  }

  /** A call on a chat that is up already is moved or answered, never a second one. */
  private start(cmd: CallCommandEvent): void {
    const holder = this.surfaceOf(cmd);
    if (cmd.chatId === undefined) throw new Error('start needs a chatId');
    const there = this.onChat(cmd.chatId);
    if (there !== undefined) return this.hold(there, cmd);
    this.open(cmd.kind ?? 'agent', cmd.chatId, holder);
  }

  /** An agent is calling: no surface holds the line until one answers, and unanswered it is missed. */
  ring(call: { callId: string; chatId: string; message?: string; autoAnswer?: boolean }): void {
    if (this.onChat(call.chatId) !== undefined) {
      this.o.logger.info(
        { callId: call.callId, chatId: call.chatId },
        'calls: chat is on a call, not ringing',
      );
      return;
    }
    const record: CallRecord = {
      callId: call.callId,
      kind: 'agent',
      chatId: call.chatId,
      state: 'ringing',
      ...(call.message !== undefined ? { message: call.message } : {}),
      ...(call.autoAnswer === true ? { autoAnswer: true } : {}),
      surfaceId: null,
      surfaceKind: null,
      sessionId: null,
      startedAt: this.now(),
      rev: 1,
    };
    this.records.set(record.callId, record);
    const missed = setTimeout(() => this.end(record.callId, 'unanswered'), this.ringMs);
    missed.unref();
    this.deadlines.set(record.callId, missed);
    this.o.emit({ type: 'call.record', record });
  }

  private open(
    kind: CallKind,
    chatId: string,
    holder: { surfaceId: string; surfaceKind: string },
  ): CallRecord {
    for (const other of this.snapshot()) {
      if (other.surfaceId === holder.surfaceId) this.end(other.callId, 'replaced_by_new_dial');
    }
    const record: CallRecord = {
      callId: (this.o.newId ?? randomUUID)(),
      kind,
      chatId,
      state: 'connecting',
      ...holder,
      sessionId: null,
      startedAt: this.now(),
      rev: 1,
    };
    this.records.set(record.callId, record);
    this.o.store.save(this.snapshot());
    this.o.emit({ type: 'call.record', record });
    return record;
  }

  /**
   * Run `record`, a call the server is moving, on `chatId` (spec/07 § Switching a call's chat): a call
   * already run here changes chat, any other is taken up from the host that ran it. A surface taking
   * the call as it moves is `holder`. The old chat's unsaid words and reading place mean nothing on
   * the new one, so neither is carried. The record is returned, and announced only when the call was
   * here already: the server announces one it has moved.
   */
  take(
    record: CallRecord,
    chatId: string,
    holder?: { surfaceId: string; surfaceKind: string },
  ): CallRecord {
    const there = this.onChat(chatId);
    if (there !== undefined && there.callId !== record.callId) {
      throw new Error('the chat is on a call already');
    }
    const mine = this.records.get(record.callId);
    if (mine !== undefined) {
      if (holder !== undefined) {
        this.hold(mine, { type: 'call.command', requestId: '', op: 'move', ...holder });
      }
      this.unspoken.delete(record.callId);
      if (this.records.get(record.callId)!.chatId !== chatId) {
        this.chatSwitched(record.callId, chatId);
      }
      return this.records.get(record.callId)!;
    }
    const { readFrom: _r, lostAt: _l, ...rest } = record;
    // A device running a direct call carries its line on; a voice agent's line is dialled afresh here.
    const state =
      record.state === 'paused'
        ? 'paused'
        : record.kind === 'direct' && holder === undefined
          ? record.state
          : 'connecting';
    const taken: CallRecord = {
      ...rest,
      ...(holder ?? {}),
      chatId,
      state,
      sessionId: null,
      ...(state === 'lost' ? { lostAt: record.lostAt ?? this.now() } : {}),
      rev: record.rev + 1,
    };
    this.records.set(taken.callId, taken);
    this.o.store.save(this.snapshot());
    if (taken.kind === 'agent') this.arrived.add(taken.callId);
    if (state === 'lost') this.armDeadline(taken);
    else if (state === 'connecting') this.awaitDial(taken.callId);
    return taken;
  }

  /** A call taken up here whose holder never dials is over: nobody is on it. */
  private awaitDial(callId: string): void {
    const timer = setTimeout(() => this.end(callId, 'line_lost'), this.windowMs);
    timer.unref();
    this.deadlines.set(callId, timer);
  }

  /** Another host runs the call now: it is forgotten here, not ended, and its session is closed. */
  release(callId: string): CallRecord | undefined {
    const record = this.records.get(callId);
    if (record === undefined) return undefined;
    clearTimeout(this.deadlines.get(callId));
    this.deadlines.delete(callId);
    this.forget(callId);
    this.o.store.save(this.snapshot());
    if (record.sessionId !== null) this.o.lines.close(record.sessionId, 'moved');
    return record;
  }

  private forget(callId: string): void {
    this.records.delete(callId);
    this.restored.delete(callId);
    this.fromLastRun.delete(callId);
    this.unspoken.delete(callId);
    this.readings.delete(callId);
    this.arrived.delete(callId);
  }

  /** Put the call in the sending surface's hands: whoever held it is hung up on. */
  private hold(record: CallRecord, cmd: CallCommandEvent): void {
    const holder = this.surfaceOf(cmd);
    if (record.surfaceId === holder.surfaceId && record.state !== 'ringing') return;
    const state = record.state === 'paused' ? 'paused' : 'connecting';
    // A direct call's new device starts reading where the old one would have carried on.
    const readFrom = record.kind === 'direct' ? this.readings.get(record.callId) : undefined;
    this.readings.delete(record.callId);
    this.change(record, state, {
      ...holder,
      sessionId: null,
      ...(readFrom !== undefined ? { readFrom } : {}),
    });
    this.letGo(record, 'transferred');
  }

  /** Close the call's line, keeping what it had still to say for the next line to carry on with. */
  private letGo(record: CallRecord, reason: string): void {
    if (record.sessionId === null) return;
    const said = this.o.lines.unspoken(record.sessionId);
    if (said !== '') this.unspoken.set(record.callId, said);
    this.o.lines.close(record.sessionId, reason);
  }

  /** A surface dials an audio session in for a call. */
  dial(d: Dial): Dialled {
    if (d.callId === undefined && d.resumes === undefined) return this.openFor(d);
    const record =
      d.callId !== undefined
        ? this.records.get(d.callId)
        : this.snapshot().find((r) => r.sessionId === d.resumes);
    if (
      record === undefined ||
      record.surfaceId !== d.surfaceId ||
      record.kind !== 'agent' ||
      record.state === 'paused'
    ) {
      return { refused: 'the call is over' };
    }
    const resume =
      record.sessionId !== null && this.o.lines.has(record.sessionId) ? record.sessionId : null;
    const afterRestart = this.restored.delete(record.callId);
    const next = this.change(record, 'connecting', { sessionId: resume ?? d.sessionId });
    return {
      record: next,
      resume,
      afterRestart,
      unspoken: this.takeUnspoken(record.callId),
      arrived: this.arrived.delete(record.callId),
    };
  }

  /** A dial that names no call: an older build starting one, or moving the chat's call to itself. */
  private openFor(d: Dial): Dialled {
    const holder = { surfaceId: d.surfaceId, surfaceKind: d.surfaceKind };
    const there = d.takeOver === true ? this.onChat(d.chatId) : undefined;
    if (there !== undefined)
      this.hold(there, { type: 'call.command', requestId: '', op: 'move', ...holder });
    const record = there ?? this.open('agent', d.chatId, holder);
    const next = this.change(this.records.get(record.callId)!, 'connecting', {
      sessionId: d.sessionId,
    });
    return {
      record: next,
      resume: null,
      afterRestart: false,
      unspoken: this.takeUnspoken(record.callId),
      arrived: false,
    };
  }

  private takeUnspoken(callId: string): string {
    const words = this.unspoken.get(callId) ?? '';
    this.unspoken.delete(callId);
    return words;
  }

  /** The session's first state past connecting, or a resumed line coming back. */
  live(callId: string, sessionId: string): void {
    const record = this.records.get(callId);
    if (
      record?.sessionId === sessionId &&
      (record.state === 'connecting' || record.state === 'lost')
    ) {
      this.change(record, 'live');
    }
  }

  /** The session's connection dropped: it is held for its holder to redial. */
  lost(callId: string, sessionId: string): void {
    const record = this.records.get(callId);
    if (
      record?.sessionId === sessionId &&
      (record.state === 'connecting' || record.state === 'live')
    ) {
      this.change(record, 'lost', { lostAt: this.now() });
    }
  }

  /** A session ended on its own (hung up by the agent, failed, out of money): the call ends with it. */
  sessionEnded(callId: string, sessionId: string, reason: string): void {
    if (this.records.get(callId)?.sessionId === sessionId) this.end(callId, reason);
  }

  /** The call moved to another chat: the voice agent's switch, or `patch_switch_call` on a direct call. */
  chatSwitched(callId: string, chatId: string): void {
    const record = this.records.get(callId);
    if (record === undefined) return;
    // A reading position is a message number in one chat: on the new chat it would
    // skip every reply up to that number, so it goes with the move.
    this.readings.delete(callId);
    const { readFrom: _r, ...rest } = record;
    this.records.set(callId, rest);
    this.change(rest, rest.state, { chatId });
  }

  /** Where a direct call's holder would carry on reading; from any other surface it is ignored. */
  directReading(
    callId: string,
    surfaceId: string,
    chatId: string,
    at: { seq: number; offset: number },
  ): void {
    const record = this.records.get(callId);
    if (record?.kind !== 'direct' || record.surfaceId !== surfaceId) return;
    // A report posted from the chat the call has since left is that chat's position.
    if (record.chatId !== chatId) return;
    this.readings.set(callId, at);
  }

  /** A direct call's engines are running on its holder: it is live. True when this is the call's first line. */
  directLive(callId: string): boolean {
    const record = this.records.get(callId);
    if (record?.kind !== 'direct' || (record.state !== 'connecting' && record.state !== 'lost')) {
      return false;
    }
    this.change(record, 'live');
    return record.state === 'connecting';
  }

  /**
   * A surface has no connection left, so a call it held has lost its line: a direct call, whose line
   * runs on the surface, and a voice agent call it has not dialled yet. Once dialled, an agent call's
   * line is its own audio socket.
   */
  surfaceGone(surfaceId: string): void {
    for (const record of this.snapshot()) {
      if (
        record.surfaceId === surfaceId &&
        (record.kind === 'direct' || record.sessionId === null) &&
        (record.state === 'connecting' || record.state === 'live')
      ) {
        this.change(record, 'lost', { lostAt: this.now() });
      }
    }
  }

  close(): void {
    for (const timer of this.deadlines.values()) clearTimeout(timer);
    this.deadlines.clear();
  }
}
