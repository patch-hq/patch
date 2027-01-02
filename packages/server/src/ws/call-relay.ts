import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Logger } from 'pino';
import { z } from 'zod';
import {
  CallRecord as CallRecordSchema,
  applyCallRecord,
  EMPTY_CALL_SET,
  replaceCallSet,
  type CallAckEvent,
  type CallCommandEvent,
  type CallRecord,
  type CallRecordEvent,
  type CallSet,
  type CallSetEvent,
  type WireEvent,
} from '@patch/wire';

export interface CallRelayDeps {
  logger: Logger;
  sendToAll(event: WireEvent): number;
  /** An agent's call rang for 30 seconds and nobody answered. */
  onMissed(record: CallRecord): void;
  /** A ring has ended, answered or not: phones that rang from a push are told to stop. */
  onRingEnded?(record: CallRecord): void;
  /** Send to a host as `surfaceId`; false when no link to it is up. */
  sendToHost(hostId: string, surfaceId: string, event: WireEvent): boolean;
  /** Whether a surface has a connection open now. */
  isConnected(surfaceId: string): boolean;
  /** The host a chat lives on. */
  hostOfChat(chatId: string): Promise<string | undefined>;
  /** A surface asked for a call to go to a chat (`CallSwitcher`). */
  switchTo?(
    surface: { surfaceId: string; surfaceKind: string },
    to: { callId: string; chatId: string },
  ): void;
  /** The set of call records changed. */
  onRecordsChanged?(): void;
  /** Where the hosts' last records are kept across this server's restart; none in tests. */
  path?: string;
}

const Persisted = z.record(z.string(), z.array(CallRecordSchema));

/** Every call of a host whose link is down reads lost: none is on a live line any more. A paused call has no line to lose. */
function linesLost(known: CallSet): CallSet {
  const at = Date.now();
  return Object.values(known.calls)
    .filter((r) => r.state === 'connecting' || r.state === 'live')
    .reduce(
      (set, r) => applyCallRecord(set, { ...r, state: 'lost', lostAt: at, rev: r.rev + 1 }),
      known,
    );
}

/** How many calls' hosts are remembered, so a host that lost a call long ago still cannot bring it back. */
const OWNERS_KEPT = 500;

/**
 * Each host owns its calls' records (spec/07 § A call is a record). The server
 * remembers each host's last records so a surface that connects is told every
 * call, sends a surface's commands to the host the call lives on, and tells a
 * host when a surface that held a call has gone. It keeps them across its own
 * restart, read back as lost until each host states its records again: a
 * surface told a set without its call would take the call for over.
 */
export class CallRelay {
  private readonly sets = new Map<string, CallSet>();
  /** The one host each call is run by: the first to state it, until `moved` hands it to another. */
  private readonly owners = new Map<string, string>();
  /** The name of the chat each moved call went to, for telling a host that missed its release again. */
  private readonly movedTo = new Map<string, string>();
  /** The host that took each call whose move was then given up, for the same. */
  private readonly givenUp = new Map<string, string>();
  /** The host a call is being taken by, whose word on it waits for its answer. */
  private readonly taking = new Map<string, string>();

  constructor(private readonly d: CallRelayDeps) {
    for (const [hostId, records] of Object.entries(this.load())) {
      this.sets.set(hostId, linesLost(replaceCallSet(EMPTY_CALL_SET, records)));
      for (const r of records) this.own(r.callId, hostId);
    }
  }

  private own(callId: string, hostId: string): void {
    this.owners.delete(callId);
    this.owners.set(callId, hostId);
    for (const [oldest] of this.owners) {
      if (this.owners.size <= OWNERS_KEPT) break;
      this.owners.delete(oldest);
      this.movedTo.delete(oldest);
      this.givenUp.delete(oldest);
    }
  }

  /**
   * Whether `hostId` runs the call, so its word on it counts. A host still stating a call that has
   * moved to another host missed its release (its link was down), and is told again.
   */
  private runs(hostId: string, record: CallRecord): boolean {
    const owner = this.owners.get(record.callId);
    if (owner === undefined) this.own(record.callId, hostId);
    if (owner === undefined || owner === hostId) return true;
    if (this.taking.get(record.callId) !== hostId && record.state !== 'ended') {
      this.d.logger.warn(
        { callId: record.callId, hostId, owner },
        'calls: a host stated a call another host runs; told to let it go',
      );
      this.release(hostId, record.callId);
    }
    return false;
  }

  /** Tell a host the call is no longer its own. */
  private release(hostId: string, callId: string): void {
    this.d.sendToHost(hostId, 'server', {
      type: 'call.release',
      callId,
      toName: this.movedTo.get(callId) ?? 'another chat',
      ...(this.givenUp.get(callId) === hostId ? { abandoned: true } : {}),
    });
  }

  /** `hostId` took the call, or may have, and the move was then given up: the call never came to it. */
  giveUp(hostId: string, callId: string): void {
    this.givenUp.set(callId, hostId);
    this.release(hostId, callId);
  }

  /** The call and the host running it, by call id or by the chat it is on. */
  find(by: { callId: string } | { chatId: string }): { hostId: string; record: CallRecord } | null {
    for (const [hostId, set] of this.sets) {
      const record = Object.values(set.calls).find((r) =>
        'callId' in by ? r.callId === by.callId : r.chatId === by.chatId,
      );
      if (record !== undefined) return { hostId, record };
    }
    return null;
  }

  /** While `hostId` is being asked to take the call, what it says of it waits for its answer. */
  takeBegins(callId: string, hostId: string): void {
    this.taking.set(callId, hostId);
  }

  takeEnds(callId: string): void {
    this.taking.delete(callId);
  }

  /** `toHostId` has taken the call, as `record`: it runs it from now on, and every surface is told. */
  moved(record: CallRecord, toHostId: string, toName: string): void {
    const from = this.find({ callId: record.callId });
    if (from !== null && from.hostId !== toHostId) {
      const { [record.callId]: _gone, ...calls } = this.sets.get(from.hostId)!.calls;
      this.sets.set(from.hostId, { ...this.sets.get(from.hostId)!, calls });
    }
    this.own(record.callId, toHostId);
    this.movedTo.set(record.callId, toName);
    this.givenUp.delete(record.callId);
    // A call that has been on this host before is remembered there at an older rev, and still applies.
    this.sets.set(toHostId, applyCallRecord(this.sets.get(toHostId) ?? EMPTY_CALL_SET, record));
    this.changed();
    this.d.sendToAll({ type: 'call.record', record });
    this.tellGone(toHostId);
    if (from !== null && from.hostId !== toHostId) this.release(from.hostId, record.callId);
  }

  /** A file that cannot be read loses only what a host states again when it connects. */
  private load(): Record<string, CallRecord[]> {
    if (this.d.path === undefined) return {};
    try {
      return Persisted.parse(JSON.parse(readFileSync(this.d.path, 'utf8')));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.d.logger.error(
          { err, path: this.d.path },
          'calls: the kept records are unreadable; starting with none',
        );
      }
      return {};
    }
  }

  private save(): void {
    if (this.d.path === undefined) return;
    const kept = Object.fromEntries(
      [...this.sets].map(([hostId, set]) => [hostId, Object.values(set.calls)]),
    );
    try {
      mkdirSync(dirname(this.d.path), { recursive: true });
      const tmp = `${this.d.path}.tmp`;
      writeFileSync(tmp, JSON.stringify(kept), 'utf8');
      renameSync(tmp, this.d.path);
    } catch (err) {
      this.d.logger.error({ err, path: this.d.path }, 'calls: could not keep the records');
    }
  }

  /** The records changed: kept, and the surfaces' views of them brought up to date. */
  private changed(): void {
    this.save();
    this.d.onRecordsChanged?.();
  }

  /** Every call record the hosts hold. */
  records(): CallRecord[] {
    return [...this.sets.values()].flatMap((set) => Object.values(set.calls));
  }

  /** Every call on the account, for a surface that has just connected or whose view of it changed. */
  snapshot(): CallSetEvent {
    return { type: 'call.set', records: this.records() };
  }

  /** A host's record or set: kept, and passed to every surface. */
  fromHost(hostId: string, event: CallRecordEvent | CallSetEvent): void {
    const known = this.sets.get(hostId) ?? EMPTY_CALL_SET;
    if (event.type === 'call.set') {
      this.sets.set(
        hostId,
        replaceCallSet(
          known,
          event.records.filter((r) => this.runs(hostId, r)),
        ),
      );
      this.d.sendToAll(this.snapshot());
      this.changed();
      this.tellGone(hostId);
      return;
    }
    if (!this.runs(hostId, event.record)) return;
    const before = known.calls[event.record.callId];
    this.sets.set(hostId, applyCallRecord(known, event.record));
    this.changed();
    this.d.sendToAll(event);
    this.tellGone(hostId);
    if (before?.state === 'ringing' && event.record.state !== 'ringing') {
      this.d.onRingEnded?.(event.record);
    }
    if (before?.state === 'ringing' && event.record.endReason === 'unanswered') {
      this.d.onMissed(event.record);
    }
  }

  /**
   * The host's link dropped: no call it holds is on a live line any more, so each
   * reads lost at once rather than live until a silence timer notices. The host
   * states its records again when it returns, which replaces these.
   */
  hostDown(hostId: string): void {
    const known = this.sets.get(hostId);
    if (known === undefined) return;
    const lost = linesLost(known);
    if (lost === known) return;
    this.sets.set(hostId, lost);
    this.d.sendToAll(this.snapshot());
    this.changed();
  }

  /** The host is gone for good: its calls go with it. */
  forget(hostId: string): void {
    if (!this.sets.delete(hostId)) return;
    this.d.sendToAll(this.snapshot());
    this.changed();
  }

  private async hostOf(
    callId: string | undefined,
    chatId: string | undefined,
  ): Promise<string | undefined> {
    for (const [hostId, set] of this.sets) {
      if (Object.values(set.calls).some((r) => r.callId === callId)) return hostId;
    }
    return chatId === undefined ? undefined : await this.d.hostOfChat(chatId);
  }

  /**
   * A surface's command goes to the host its call or chat is on; the surface is told it was handed on. `later`: that
   * host is not linked, so nothing was handed on and nothing is acknowledged: the surface keeps the command for the host's return.
   * With no host for the call or chat, a surface asking to be on it is refused, so it stops waiting; to end a call that is over is done.
   */
  async command(
    surface: { surfaceId: string; surfaceKind: string },
    event: CallCommandEvent,
  ): Promise<CallAckEvent | 'later' | { refused: string }> {
    if (event.op === 'move' && event.chatId !== undefined && event.callId !== undefined) {
      // To another chat: the server finds both hosts. The surface hears how it went from the call's
      // record, or from `call.refused`; the ack says only that the command arrived.
      this.d.switchTo?.(surface, { callId: event.callId, chatId: event.chatId });
      return { type: 'call.ack', requestId: event.requestId };
    }
    const hostId = await this.hostOf(event.callId, event.chatId);
    const stamped = { ...event, surfaceId: surface.surfaceId, surfaceKind: surface.surfaceKind };
    if (hostId === undefined) {
      this.d.logger.warn(
        { op: event.op, callId: event.callId, chatId: event.chatId },
        'calls: no host for the command',
      );
      if (event.op === 'accept' || event.op === 'start') {
        return { refused: 'That call is over, or its chat is gone' };
      }
    } else if (!this.d.sendToHost(hostId, surface.surfaceId, stamped)) {
      this.d.logger.warn(
        { hostId, op: event.op },
        'calls: the host link is down; the command was not delivered',
      );
      return 'later';
    }
    return { type: 'call.ack', requestId: event.requestId };
  }

  /** A surface's last connection closed: the hosts holding its calls are told. */
  surfaceGone(surfaceId: string): void {
    for (const hostId of this.sets.keys()) this.tellGone(hostId, surfaceId);
  }

  /**
   * Tell a host which of its calls are on a surface with no connection. Asked each time the host
   * states a call as well as when a surface leaves: one that left before its call had a record, or
   * while the host or this server was away, is found here and would never leave again.
   */
  private tellGone(hostId: string, only?: string): void {
    const holders = new Set(
      Object.values(this.sets.get(hostId)?.calls ?? {})
        .filter((r) => r.state === 'connecting' || r.state === 'live')
        .flatMap((r) => (r.surfaceId === null ? [] : [r.surfaceId])),
    );
    for (const surfaceId of holders) {
      if (only !== undefined && surfaceId !== only) continue;
      if (this.d.isConnected(surfaceId)) continue;
      this.d.sendToHost(hostId, 'server', { type: 'call.surface_gone', surfaceId });
    }
  }
}
