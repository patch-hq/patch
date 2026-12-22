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
  /** The host a chat lives on. */
  hostOfChat(chatId: string): Promise<string | undefined>;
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

  constructor(private readonly d: CallRelayDeps) {
    for (const [hostId, records] of Object.entries(this.load())) {
      this.sets.set(hostId, linesLost(replaceCallSet(EMPTY_CALL_SET, records)));
    }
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
      this.sets.set(hostId, replaceCallSet(known, event.records));
      this.d.sendToAll(this.snapshot());
      this.changed();
      return;
    }
    const before = known.calls[event.record.callId];
    this.sets.set(hostId, applyCallRecord(known, event.record));
    this.changed();
    this.d.sendToAll(event);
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

  /** A surface's command goes to the host its call or chat is on; the surface is told it was handed on. */
  async command(
    surface: { surfaceId: string; surfaceKind: string },
    event: CallCommandEvent,
  ): Promise<CallAckEvent> {
    const hostId = await this.hostOf(event.callId, event.chatId);
    const stamped = { ...event, surfaceId: surface.surfaceId, surfaceKind: surface.surfaceKind };
    if (hostId === undefined) {
      this.d.logger.warn(
        { op: event.op, callId: event.callId, chatId: event.chatId },
        'calls: no host for the command',
      );
    } else if (!this.d.sendToHost(hostId, surface.surfaceId, stamped)) {
      this.d.logger.warn(
        { hostId, op: event.op },
        'calls: the host link is down; the command was not delivered',
      );
    }
    return { type: 'call.ack', requestId: event.requestId };
  }

  /** A surface's last connection closed: the hosts holding its calls are told. */
  surfaceGone(surfaceId: string): void {
    for (const [hostId, set] of this.sets) {
      if (Object.values(set.calls).some((r) => r.surfaceId === surfaceId)) {
        this.d.sendToHost(hostId, 'server', { type: 'call.surface_gone', surfaceId });
      }
    }
  }
}
