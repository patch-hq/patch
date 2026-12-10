// The server-run message queue (spec/04 § Message queueing).
//
// A message that arrives while a chat is mid-turn is held HERE, not on the
// host. The server decides when each one reaches the agent:
//
//   - at a tool boundary: the host asks (`patch.queue_pull.request`) after a
//     batch of tool calls and takes whatever is waiting, in order;
//   - when the chat goes idle: the server hands over the next message itself.
//
// So a queue survives a host restart or a host being offline, because it lives
// in `<dataDir>/server-queue.json`, and every surface sees one queue.
//
// Every message for a host goes through it, an away one's included: it waits here
// until the host is back, and expires if nobody picks it up. A message handed to the host
// stays here, marked sent, until the host acknowledges it: until then it is this
// queue's own message in flight, and the chat reads running from it.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import {
  HELD_INPUT_MAX_AGE_MS,
  OUT_OF_BAND_SEQ,
  ownsTurn,
  providerCapabilities,
  type QueueDelivery,
  type ChatForkRequestEvent,
  type ChatInputEvent,
  type ChatSideRequestEvent,
  type WireEvent,
} from '@patch/wire';
import type { ChatRegistry } from './chat-registry.js';
import { hostBusy, takesMessage } from './chat-status.js';

interface QueueItem {
  localId: string;
  event: ChatInputEvent;
  queueSeq: number;
  surfaceId: string;
  queuedAt: number;
  /** Handed to the host, which has not acknowledged it yet: still this queue's message, in flight. */
  sent?: boolean;
  /** Announced to surfaces as waiting (`chat.queued`), so it is taken down when it goes. */
  shown?: boolean;
  /** ms-epoch it was handed to the host (with `sent`). */
  sentAt?: number;
  /** When it goes in, as last told to surfaces. */
  delivery?: QueueDelivery;
  /** ms-epoch since which nothing has been in its way (no turn, nothing waited on) and it still sits here. */
  freeSince?: number;
  /** A hand-over of it failed and was said so; it is tried again silently until it goes. */
  handFailedSaid?: boolean;
}

/** How many recently delivered ids are kept per chat, to tell a late control from an unknown one. */
const DELIVERED_KEPT = 100;

/** An edit's fork or a side thread for a host that is away: it carries a message, and waits here for the host. */
export type HeldRequest = ChatForkRequestEvent | ChatSideRequestEvent;

interface QueuedRequest {
  event: HeldRequest;
  surfaceId: string;
  queuedAt: number;
}

interface Persisted {
  requests?: Record<string, QueuedRequest[]>;
  queues: Record<string, QueueItem[]>;
  seq: Record<string, number>;
}

export interface ServerQueueDeps {
  chats: Pick<ChatRegistry, 'get' | 'factsOf' | 'isHostAway'>;
  /** Send a frame to one host (buffered by the link while it is offline). */
  sendTo: (hostId: string, surfaceId: string, event: WireEvent) => void;
  isOnline: (hostId: string) => boolean;
  /** Put a frame through the same pipeline a host's own frame takes, so surfaces and observers see it. */
  inject: (event: WireEvent) => void;
  /** The work this queue owes a chat changed outside a host frame (a message cancelled). */
  onOwedChange?: (chatId: string) => void;
  /** A person's message was taken for a chat: they are waiting on it until the queue is empty and the work ends. */
  userWaiting?: (chatId: string) => void;
  /** A message waited too long for its away host and was dropped: say so in the chat and to the host. */
  expired?: (chatId: string, event: { message: string }, heldAt: number) => void;
  /** The host is too short of memory to start more work: nothing is handed to it until it recovers. */
  hostCritical?: (hostId: string) => boolean;
  now?: () => number;
  /** How long a message may wait behind one tool call before the turn is stopped to let it through. */
  stallMs?: number;
  /** How often waiting messages are checked against `stallMs` and `stuckMs`. */
  stallSweepMs?: number;
  /** How long a message may wait with nothing in its way before the server calls it stuck. */
  stuckMs?: number;
  dataDir?: string;
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
}

export class ServerQueue {
  private queues = new Map<string, QueueItem[]>();
  private requests = new Map<string, QueuedRequest[]>();
  private seqs = new Map<string, number>();
  /** Ids that left the queue because the host took them, per chat (memory only). */
  private delivered = new Map<string, string[]>();
  /**
   * Send-now watermark per chat: the `queueSeq` of the last message a person
   * pressed ↑ on. Everything waiting at or before it goes in as soon as the
   * chat can take it; what is after it stays queued (memory only: a restart
   * drops the press, and the messages simply wait their turn).
   */
  private readonly sendNow = new Map<string, number>();
  /** Chats whose host was last told its queue holds work for them (memory only: a host is told afresh on attach). */
  private readonly told = new Set<string>();
  private readonly path: string | null;

  private sweep: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: ServerQueueDeps) {
    this.path = deps.dataDir ? join(deps.dataDir, 'server-queue.json') : null;
    this.load();
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  stop(): void {
    if (this.sweep !== null) clearInterval(this.sweep);
    this.sweep = null;
  }

  /** Announce what was restored from disk, so observers and later surfaces know about it. */
  restore(): void {
    // What waited past the limit while the server was down is failed now, not at the next sweep.
    for (const chatId of new Set([...this.queues.keys(), ...this.requests.keys()])) {
      const hostId = this.deps.chats.get(chatId)?.hostId;
      if (hostId === undefined || !this.deps.isOnline(hostId)) this.expireAway(chatId);
    }
    for (const [chatId, items] of this.queues) {
      for (const item of items) {
        // What was in flight may not have landed: it goes again, and the host answers a duplicate.
        delete item.sent;
        delete item.sentAt;
      }
      this.evaluate(chatId);
      for (const item of items) this.announce(chatId, item);
    }
    if (this.queues.size > 0 || this.requests.size > 0) this.watchStalls();
  }

  /** True when this chat has messages waiting (not yet handed to the host). */
  hasWaiting(chatId: string): boolean {
    return this.queues.get(chatId)?.some((i) => !i.sent) === true;
  }

  /** The queue owes the chat work: a message waiting, or one in flight to the host. */
  owes(chatId: string): boolean {
    return (this.queues.get(chatId)?.length ?? 0) > 0 || this.requests.has(chatId);
  }

  /** The work owed changed: the registry works the status out again, and the host hears when what it holds changed. */
  private owedChanged(chatId: string): void {
    this.deps.onOwedChange?.(chatId);
    this.tellHost(chatId, false);
  }

  /** Tell the chat's host whether this queue holds work for it, when that moved (or always, as the answer to a message it sent back). An offline host is told on attach. */
  private tellHost(chatId: string, always: boolean): void {
    const hostId = this.deps.chats.get(chatId)?.hostId;
    if (hostId === undefined || !this.deps.isOnline(hostId)) return;
    const held = this.owes(chatId);
    if (this.told.has(chatId) === held && !always) return;
    if (held) this.told.add(chatId);
    else this.told.delete(chatId);
    try {
      this.deps.sendTo(hostId, '_server', { type: 'chat.queue_held', chats: [{ chatId, held }] });
    } catch (err) {
      this.deps.logger.error({ chatId, err }, 'server-queue: could not tell the host what is held');
    }
  }

  /** A host attached: it is told every chat of its own this queue holds work for, and drops any hold it kept from before. */
  hostAttached(hostId: string): void {
    const held = [...new Set([...this.queues.keys(), ...this.requests.keys()])].filter(
      (chatId) => this.deps.chats.get(chatId)?.hostId === hostId,
    );
    for (const chatId of [...this.told]) {
      if (this.deps.chats.get(chatId)?.hostId === hostId) this.told.delete(chatId);
    }
    for (const chatId of held) this.told.add(chatId);
    this.deps.sendTo(hostId, '_server', {
      type: 'chat.queue_held',
      chats: held.map((chatId) => ({ chatId, held: true })),
      complete: true,
    });
  }

  /**
   * A surface sent a message. Returns true when the server took it (and
   * acknowledged it); false when it goes to the host on another road (an
   * an open question takes it as the answer).
   * A message for a chat with nothing running goes straight on, as sent.
   */
  enqueue(surfaceId: string, event: ChatInputEvent | HeldRequest): boolean {
    const chat = this.deps.chats.get(event.chatId);
    if (event.type !== 'chat.input') return this.holdRequest(surfaceId, event, chat?.hostId);
    if (!chat || this.asking(event.chatId)) return false;
    const held = this.queues.get(event.chatId)?.find((i) => i.localId === event.localId);
    if (held) {
      // A redelivery from a surface that did not see the acknowledgement. One in
      // flight goes again: the host is the authority on whether it has it.
      if (held.sent) this.deps.sendTo(chat.hostId, surfaceId, event);
      else this.ack(surfaceId, event);
      return true;
    }
    const queueSeq = (this.seqs.get(event.chatId) ?? 0) + 1;
    this.seqs.set(event.chatId, queueSeq);
    if (event.origin !== 'machine') this.deps.userWaiting?.(event.chatId);
    const item: QueueItem = {
      localId: event.localId,
      event,
      queueSeq,
      surfaceId,
      queuedAt: this.now(),
    };
    const items = this.queues.get(event.chatId) ?? [];
    const goesNow =
      items.length === 0 &&
      this.deps.isOnline(chat.hostId) &&
      !this.busy(event.chatId) &&
      !this.deps.hostCritical?.(chat.hostId);
    items.push(item);
    this.queues.set(event.chatId, items);
    if (goesNow) this.hand(chat.hostId, event.chatId, item);
    this.save();
    // A message handed over is watched too: one the host never acknowledges is sent again.
    this.watchStalls();
    if (item.sent) this.owedChanged(event.chatId);
    else {
      // Waiting here: the server acknowledges it. One sent on is acknowledged by the host.
      this.ack(surfaceId, event);
      this.refresh(event.chatId, item);
      this.owedChanged(event.chatId);
    }
    return true;
  }

  /** An edit's fork or a side thread: held here only while its host is away; otherwise it goes straight on. */
  private holdRequest(surfaceId: string, event: HeldRequest, hostId: string | undefined): boolean {
    if (hostId === undefined || this.deps.isOnline(hostId)) return false;
    const held = this.requests.get(event.chatId) ?? [];
    if (!held.some((r) => r.event.localId === event.localId)) {
      held.push({ event, surfaceId, queuedAt: this.now() });
      this.requests.set(event.chatId, held);
      this.save();
      this.watchStalls();
      this.owedChanged(event.chatId);
    }
    return true;
  }

  /**
   * Look at a frame from a host before anything else does. Returns the frame
   * to pass on. The chat's own status comes from the registry's facts, and
   * `hostFactsChanged` is told when they change.
   */
  gate(event: WireEvent): WireEvent {
    if (event.type === 'host.offline') {
      // What was in flight to it may not have arrived: send it again on its return.
      for (const [chatId, items] of this.queues) {
        if (this.deps.chats.get(chatId)?.hostId !== event.hostId) continue;
        for (const item of items) {
          delete item.sent;
          delete item.sentAt;
        }
        this.refresh(chatId);
      }
      return event;
    }
    if (event.type === 'host.queue_input') {
      this.requeue(event.event);
      this.tellHost(event.event.chatId, true);
      return event;
    }
    // The host has the message (or refused it): it is no longer in flight.
    if (
      (event.type === 'chat.input_ack' && typeof event.forSurfaceId !== 'string') ||
      (event.type === 'chat.error' && event.rejectedLocalId !== undefined)
    ) {
      this.landed(
        event.chatId,
        event.type === 'chat.error' ? event.rejectedLocalId! : event.localId,
      );
    } else if (
      event.type === 'chat.state' &&
      event.status !== undefined &&
      event.status !== 'active'
    ) {
      this.clear(event.chatId);
    }
    return event;
  }

  /** An in-flight message was acknowledged or refused by the host. */
  private landed(chatId: string, localId: string): void {
    const items = this.queues.get(chatId);
    const at = items?.findIndex((i) => i.localId === localId && i.sent) ?? -1;
    if (!items || at < 0) return;
    items.splice(at, 1);
    if (items.length === 0) this.queues.delete(chatId);
    this.noteDelivered(chatId, [localId]);
    this.save();
    this.owedChanged(chatId);
    const host = this.deps.chats.get(chatId)?.hostId;
    if (host !== undefined) this.hostFactsChanged(chatId, host);
  }

  /** The turn is parked on something a message settles (a question, a hand-off): it cannot pull, and the message goes to the host. */
  private asking(chatId: string): boolean {
    return this.deps.chats.factsOf(chatId)?.host.requests.some(takesMessage) === true;
  }

  /**
   * The host's facts for a chat changed. A turn that started ends the release
   * guard. Waiting messages go to a host that can take them: all of them to a
   * chat blocked in a question, which a message answers (spec/02 § Questions are
   * not approvals), the next one to a chat with nothing running.
   */
  hostFactsChanged(chatId: string, hostId: string): void {
    if (this.deps.isOnline(hostId)) {
      this.flushRequests(chatId, hostId);
      if (this.hasWaiting(chatId)) {
        if (this.asking(chatId)) this.handOver(chatId, hostId);
        else if (!this.busy(chatId) && !this.deps.hostCritical?.(hostId)) {
          this.release(chatId, hostId);
        }
      } else this.sendNow.delete(chatId);
    }
    this.refresh(chatId);
  }

  /**
   * The host stated what it holds for a chat. A message handed to it that the
   * host neither acknowledged nor holds (running, about to start, owed or
   * retrying) was dropped on the way: it is waiting here again.
   */
  hostSnapshot(chatId: string, hostId: string): void {
    const items = this.queues.get(chatId);
    if (!this.hostHolds(chatId) && items?.some((i) => i.sent)) {
      for (const item of items) {
        delete item.sent;
        delete item.sentAt;
      }
      this.save();
    }
    this.hostFactsChanged(chatId, hostId);
  }

  /** The host's own facts show work it holds for the chat: running, about to start, owed or retrying. */
  private hostHolds(chatId: string): boolean {
    const facts = this.deps.chats.factsOf(chatId)?.host;
    return (
      facts !== undefined &&
      (facts.turns.length > 0 ||
        facts.pending > 0 ||
        facts.owed !== null ||
        facts.retrying !== null)
    );
  }

  /** Requests held for a host that is back go to it now, in order. */
  private flushRequests(chatId: string, hostId: string): void {
    const held = this.requests.get(chatId);
    if (!held) return;
    this.requests.delete(chatId);
    this.save();
    for (const r of held) this.deps.sendTo(hostId, r.surfaceId, r.event);
    this.owedChanged(chatId);
  }

  /** A host's memory went critical or recovered: what waits for it goes when it can take it. */
  hostHealthChanged(hostId: string): void {
    for (const chatId of [...this.queues.keys()]) {
      if (this.deps.chats.get(chatId)?.hostId === hostId) this.hostFactsChanged(chatId, hostId);
    }
  }

  /**
   * The host sent a turn back: one it was handed and cannot start now, or one it
   * began itself (a goal resubmit, a hook). A turn it was handed returns to its
   * place; a new one joins the end.
   */
  private requeue(event: ChatInputEvent): void {
    const chatId = event.chatId;
    const items = this.queues.get(chatId) ?? [];
    let item = items.find((i) => i.localId === event.localId);
    if (item) {
      delete item.sent;
      delete item.sentAt;
      item.event = event;
    } else {
      const queueSeq = (this.seqs.get(chatId) ?? 0) + 1;
      this.seqs.set(chatId, queueSeq);
      item = { localId: event.localId, event, queueSeq, surfaceId: '_host', queuedAt: this.now() };
      items.push(item);
      this.queues.set(chatId, items);
      this.deps.onOwedChange?.(chatId);
    }
    this.save();
    this.refresh(chatId, item);
    this.watchStalls();
    // Not handed on here: the host sent it back because it is busy, and the next
    // change in its facts (the turn ending) is what releases it.
  }

  /**
   * A message waits for the agent's current tool call to return. If that call
   * never does, nothing is handed over and the message waits for ever: once the
   * message and a tool call have both waited past the stall window, stop the turn
   * so the queue drains. A turn paused on an approval is the person's own pause.
   */
  private watchStalls(): void {
    if (this.sweep !== null) return;
    this.sweep = setInterval(() => this.stalled(), this.deps.stallSweepMs ?? 15_000);
    this.sweep.unref?.();
  }

  private stalled(): void {
    const stallMs = this.deps.stallMs ?? 180_000;
    let waiting = false;
    for (const chatId of this.requests.keys()) {
      const hostId = this.deps.chats.get(chatId)?.hostId;
      if (hostId === undefined || !this.deps.isOnline(hostId)) this.expireAway(chatId);
      waiting = true;
    }
    for (const [chatId, items] of this.queues) {
      const next = items.find((i) => !i.sent);
      if (!next) {
        const hostId = this.deps.chats.get(chatId)?.hostId;
        if (hostId !== undefined && this.deps.isOnline(hostId)) this.unstick(chatId, hostId);
        waiting = true;
        continue;
      }
      const hostId = this.deps.chats.get(chatId)?.hostId;
      if (hostId === undefined || !this.deps.isOnline(hostId)) {
        this.expireAway(chatId);
        waiting = true;
        continue;
      }
      waiting = true;
      this.unstick(chatId, hostId);
      const facts = this.deps.chats.factsOf(chatId)?.host;
      // An open approval is the person's own pause. A question or hand-off a message
      // settles is not: the message goes to the host at once, and one still waiting
      // behind it is the stuck case above, so a tool call that never returns is stopped.
      if (!facts || facts.toolSince === null || facts.requests.some((r) => !takesMessage(r))) {
        continue;
      }
      if (this.now() - facts.toolSince < stallMs || this.now() - next.queuedAt < stallMs) continue;
      const host = this.deps.chats.get(chatId)?.hostId;
      if (host === undefined) continue;
      this.deps.logger.warn(
        { chatId, localId: next.localId },
        'server-queue: a message is stalled behind a tool call that has not returned; stopping the turn',
      );
      this.deps.sendTo(host, next.surfaceId, {
        type: 'chat.promote_request',
        chatId,
        localId: next.localId,
      });
    }
    if (!waiting) this.stop();
  }

  /**
   * A message that sits with no turn running and nothing the server waits on is
   * stuck: it is handed over again, and if it still is not in, the surfaces are
   * told (`delivery.when: 'stuck'`). A message handed over that the host neither
   * acknowledged nor holds is taken back and sent again. Never left silent.
   */
  private unstick(chatId: string, hostId: string): void {
    const items = this.queues.get(chatId);
    if (!items) return;
    const stuckMs = this.deps.stuckMs ?? 20_000;
    const now = this.now();
    if (!this.hostHolds(chatId)) {
      const lost = items.filter((i) => i.sent && now - (i.sentAt ?? now) >= stuckMs);
      if (lost.length > 0) {
        this.deps.logger.warn(
          { chatId, localId: lost[0]!.localId },
          'server-queue: a message handed to the host was never acknowledged; sending it again',
        );
        for (const item of lost) {
          delete item.sent;
          delete item.sentAt;
        }
        this.save();
        this.hostFactsChanged(chatId, hostId);
        return;
      }
    }
    const waiting = items.find((i) => !i.sent);
    if (waiting?.freeSince !== undefined && now - waiting.freeSince >= stuckMs) {
      if (waiting.delivery?.when !== 'stuck') {
        this.deps.logger.warn(
          { chatId, localId: waiting.localId },
          'server-queue: a message is waiting with nothing in its way; handing it over again',
        );
      }
      this.hostFactsChanged(chatId, hostId);
      return;
    }
    this.refresh(chatId);
  }

  /**
   * Work out, for each waiting message, when it will go in as the server will do
   * it (`QueueDelivery`). Updates the items and returns those whose answer
   * changed; nothing is announced here.
   */
  private evaluate(chatId: string): QueueItem[] {
    const items = this.queues.get(chatId);
    if (!items) return [];
    const chat = this.deps.chats.get(chatId);
    const facts = this.deps.chats.factsOf(chatId);
    const host = facts?.host;
    const now = this.now();
    const stuckMs = this.deps.stuckMs ?? 20_000;
    const online = chat !== undefined && this.deps.isOnline(chat.hostId);
    const steers = providerCapabilities(chat?.model).steer;
    const inFlight = items.some((i) => i.sent);
    const changed: QueueItem[] = [];
    let ownTurnAhead = false;
    for (const item of items) {
      if (item.sent) continue;
      if (ownsTurn(item.event)) ownTurnAhead = true;
      let when: QueueDelivery['when'];
      let reason: QueueDelivery['reason'];
      let free = false;
      if (!online || (chat !== undefined && this.deps.chats.isHostAway(chat.hostId))) {
        when = 'held';
        reason = 'host_away';
      } else if (host?.requests.some((r) => !takesMessage(r))) {
        when = 'held';
        reason = 'approval';
      } else if (host && host.turns.length === 0 && this.deps.hostCritical?.(chat!.hostId)) {
        when = 'held';
        reason = 'memory';
      } else if (host && host.turns.length > 0 && steers && !ownTurnAhead) {
        when = 'tool';
      } else {
        when = 'turn';
        free =
          !(host && (host.turns.length > 0 || host.pending > 0 || host.retrying !== null)) &&
          !inFlight;
      }
      if (free) item.freeSince ??= now;
      else delete item.freeSince;
      if (free && item.freeSince !== undefined && now - item.freeSince >= stuckMs) when = 'stuck';
      const prev = item.delivery;
      if (prev?.when === when && prev.reason === reason) continue;
      item.delivery = { when, ...(reason ? { reason } : {}), since: now };
      changed.push(item);
    }
    return changed;
  }

  /** Tell surfaces about every waiting message whose delivery changed, and `also` regardless. */
  private refresh(chatId: string, also?: QueueItem): void {
    const changed = this.evaluate(chatId);
    if (changed.length > 0 || also) this.save();
    for (const item of changed) if (item !== also) this.announce(chatId, item);
    if (also) this.announce(chatId, also);
  }

  private noteDelivered(chatId: string, localIds: string[]): void {
    const kept = [...(this.delivered.get(chatId) ?? []), ...localIds].slice(-DELIVERED_KEPT);
    this.delivered.set(chatId, kept);
  }

  /**
   * A queue control the server cannot do: said to the surface that asked, never a
   * silent no-op. `delivered` when the message already went to the host or was taken
   * in; `unknown` when the server holds no such message.
   */
  refuse(
    action: 'unqueue' | 'promote' | 'edit',
    chatId: string,
    localId: string,
    surfaceId: string,
  ): void {
    const delivered =
      this.queues.get(chatId)?.some((i) => i.localId === localId && i.sent) === true ||
      this.delivered.get(chatId)?.includes(localId) === true;
    this.deps.inject({
      type: 'chat.queue_refused',
      chatId,
      localId,
      action,
      reason: delivered ? 'delivered' : 'unknown',
      forSurfaceId: surfaceId,
    });
  }

  /** Messages that waited past the limit for a host that is still away are dropped, and said so. */
  private expireAway(chatId: string): void {
    const items = this.queues.get(chatId) ?? [];
    const cutoff = this.now() - HELD_INPUT_MAX_AGE_MS;
    const lateRequests = (this.requests.get(chatId) ?? []).filter((r) => r.queuedAt < cutoff);
    if (lateRequests.length > 0) {
      const kept = (this.requests.get(chatId) ?? []).filter((r) => !lateRequests.includes(r));
      if (kept.length === 0) this.requests.delete(chatId);
      else this.requests.set(chatId, kept);
      for (const r of lateRequests) this.deps.expired?.(chatId, r.event, r.queuedAt);
    }
    const late = items.filter((i) => !i.sent && i.queuedAt < cutoff);
    if (late.length === 0) {
      if (lateRequests.length > 0) {
        this.save();
        this.owedChanged(chatId);
      }
      return;
    }
    const kept = items.filter((i) => !late.includes(i));
    if (kept.length === 0) this.queues.delete(chatId);
    else this.queues.set(chatId, kept);
    this.save();
    for (const item of late) {
      this.deps.inject({
        type: 'chat.dequeued',
        chatId,
        localId: item.localId,
        reason: 'cancelled',
      });
      this.deps.expired?.(chatId, item.event, item.queuedAt);
    }
    this.owedChanged(chatId);
  }

  /** A host left the account: nothing waiting for it will be delivered. */
  dropHost(hostId: string): void {
    for (const chatId of [...this.requests.keys()]) {
      if (this.deps.chats.get(chatId)?.hostId !== hostId) continue;
      this.requests.delete(chatId);
      this.owedChanged(chatId);
    }
    for (const [chatId, items] of [...this.queues]) {
      if (this.deps.chats.get(chatId)?.hostId !== hostId) continue;
      this.queues.delete(chatId);
      for (const item of items) {
        this.deps.inject({
          type: 'chat.dequeued',
          chatId,
          localId: item.localId,
          reason: 'cancelled',
        });
      }
      this.owedChanged(chatId);
    }
    this.save();
  }

  /** A person stopped the chat: what an agent or the host had queued for it goes too. */
  dropMachine(chatId: string): void {
    const items = this.queues.get(chatId);
    if (!items?.some((i) => !i.sent && this.isMachine(i))) return;
    const kept: QueueItem[] = [];
    for (const item of items) {
      if (!item.sent && this.isMachine(item)) {
        this.deps.inject({
          type: 'chat.dequeued',
          chatId,
          localId: item.localId,
          reason: 'cancelled',
        });
      } else kept.push(item);
    }
    if (kept.length === 0) this.queues.delete(chatId);
    else this.queues.set(chatId, kept);
    this.save();
    if (kept.length === 0) this.owedChanged(chatId);
  }

  private isMachine(item: QueueItem): boolean {
    return item.event.origin === 'machine';
  }

  /** Messages waiting for a blocked question are answers too; hand them over in order. */
  private handOver(chatId: string, host: string): void {
    for (const item of this.queues.get(chatId) ?? []) {
      if (!item.sent && !this.hand(host, chatId, item)) break;
    }
    this.save();
  }

  /** The host asked, at a tool boundary: everything waiting for this chat, oldest first. */
  pull(chatId: string): ChatInputEvent[] {
    const items = this.queues.get(chatId);
    if (!items) return [];
    // The leading run of plain messages, in order: a turn that needs its own run
    // stops it, so nothing is delivered ahead of one queued before it.
    const waiting: QueueItem[] = [];
    for (const item of items) {
      if (item.sent) continue;
      if (ownsTurn(item.event)) break;
      waiting.push(item);
    }
    if (waiting.length === 0) return [];
    const rest = items.filter((i) => !waiting.includes(i));
    if (rest.length === 0) this.queues.delete(chatId);
    else this.queues.set(chatId, rest);
    this.noteDelivered(
      chatId,
      waiting.map((i) => i.localId),
    );
    this.save();
    this.refresh(chatId);
    return waiting.map((i) => i.event);
  }

  /** A surface cancelled a waiting message. True when it was ours. */
  unqueue(chatId: string, localId: string): boolean {
    const items = this.queues.get(chatId);
    const at = items?.findIndex((i) => i.localId === localId && !i.sent) ?? -1;
    if (!items || at < 0) return false;
    items.splice(at, 1);
    if (items.length === 0) this.queues.delete(chatId);
    this.save();
    this.deps.inject({ type: 'chat.dequeued', chatId, localId, reason: 'cancelled' });
    if (items.length === 0) this.owedChanged(chatId);
    else this.refresh(chatId);
    return true;
  }

  /** A surface edited a waiting message. True when it was ours. */
  edit(chatId: string, localId: string, message: string): boolean {
    const item = this.queues.get(chatId)?.find((i) => i.localId === localId && !i.sent);
    if (!item) return false;
    if (message.trim() === '' && (item.event.attachments?.length ?? 0) === 0) {
      return this.unqueue(chatId, localId);
    }
    item.event = { ...item.event, message };
    this.save();
    this.announce(chatId, item);
    return true;
  }

  /**
   * A surface pressed send now (↑) on a waiting message. True when it was ours.
   * That message and every waiting message before it go in now, in their order;
   * the ones after it stay queued. The running turn is stopped; when the chat
   * goes idle those are handed over, and nothing is reordered.
   */
  promote(chatId: string, localId: string, surfaceId: string): boolean {
    const items = this.queues.get(chatId);
    const target = items?.find((i) => i.localId === localId && !i.sent);
    if (!target) return false;
    this.sendNow.set(chatId, Math.max(this.sendNow.get(chatId) ?? 0, target.queueSeq));
    const host = this.deps.chats.get(chatId)?.hostId;
    if (host === undefined) return false;
    // Nothing running to stop: it goes in as the chat's next turn, now.
    if (!this.busy(chatId)) this.hostFactsChanged(chatId, host);
    else this.deps.sendTo(host, surfaceId, { type: 'chat.promote_request', chatId, localId });
    return true;
  }

  /**
   * A turn is running on the host, or a message handed to it has not landed
   * yet. The host's own facts, not the chat's status, which reads running for
   * what this queue owes and must not hold back a release.
   */
  private busy(chatId: string): boolean {
    const facts = this.deps.chats.factsOf(chatId);
    return (
      (facts !== undefined && hostBusy(facts)) ||
      this.queues.get(chatId)?.some((i) => i.sent) === true
    );
  }

  private release(chatId: string, host: string | null): void {
    const item = this.queues.get(chatId)?.find((i) => !i.sent);
    if (!item) return;
    if (host === null || !this.deps.isOnline(host)) {
      // Nothing is lost: it stays queued and goes when the chat next reports idle.
      this.deps.logger.warn({ chatId }, 'server-queue: host not reachable; message stays queued');
      return;
    }
    // A send now (↑) hands over everything up to the one pressed, in order;
    // otherwise the queue goes one message at a time.
    const mark = this.sendNow.get(chatId);
    if (mark !== undefined && item.queueSeq <= mark) {
      for (const next of this.queues.get(chatId) ?? []) {
        if (next.sent) continue;
        if (next.queueSeq > mark || !this.hand(host, chatId, next)) break;
      }
      this.sendNow.delete(chatId);
      this.save();
      return;
    }
    if (this.hand(host, chatId, item)) this.save();
  }

  /** Send a message to the host. It stays here, in flight, until the host acknowledges it. */
  private hand(host: string, chatId: string, item: QueueItem): boolean {
    // In flight before it leaves: a host in this process answers inside the send.
    item.sent = true;
    item.sentAt = this.now();
    try {
      this.deps.sendTo(host, item.surfaceId, item.event);
    } catch (err) {
      // Not on the server's disk, so not handed over: it stays queued.
      delete item.sent;
      delete item.sentAt;
      this.deps.logger.error(
        { chatId, err },
        'server-queue: could not hand a message over; it stays queued',
      );
      // The server keeps trying; a re-send that actually fails is the one thing said (once).
      if (!item.handFailedSaid) {
        item.handFailedSaid = true;
        this.deps.inject({
          type: 'chat.error',
          chatId,
          error: {
            code: 'daemon_unavailable',
            message: 'A queued message could not be sent to the host. It will be sent again.',
          },
          seq: OUT_OF_BAND_SEQ,
        });
      }
      return false;
    }
    if (item.shown) {
      this.deps.inject({ type: 'chat.dequeued', chatId, localId: item.localId, reason: 'running' });
    }
    return true;
  }

  private clear(chatId: string): void {
    this.requests.delete(chatId);
    const items = this.queues.get(chatId);
    if (!items) return;
    this.queues.delete(chatId);
    this.save();
    for (const item of items) {
      this.deps.inject({
        type: 'chat.dequeued',
        chatId,
        localId: item.localId,
        reason: 'cancelled',
      });
    }
    this.owedChanged(chatId);
  }

  private ack(surfaceId: string, event: ChatInputEvent): void {
    this.deps.inject({
      type: 'chat.input_ack',
      chatId: event.chatId,
      localId: event.localId,
      forSurfaceId: surfaceId,
    });
  }

  private announce(chatId: string, item: QueueItem): void {
    // Already in the chat where it was said: a waiting chip would draw it twice.
    if (item.event.drawnAtSeq !== undefined) return;
    item.shown = true;
    this.deps.inject({
      type: 'chat.queued',
      chatId,
      localId: item.localId,
      message: item.event.message,
      queueSeq: item.queueSeq,
      ...(ownsTurn(item.event) ? { ownTurn: true } : {}),
      ...(item.delivery ? { delivery: item.delivery } : {}),
    });
  }

  private load(): void {
    if (this.path === null || !existsSync(this.path)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as Persisted;
      this.queues = new Map(Object.entries(parsed.queues ?? {}));
      this.seqs = new Map(Object.entries(parsed.seq ?? {}));
      this.requests = new Map(Object.entries(parsed.requests ?? {}));
    } catch (err) {
      // NO FALLBACK: say so, then start empty rather than guess at a damaged file.
      this.deps.logger.warn({ err }, 'server-queue: could not read the queue; starting empty');
    }
  }

  private save(): void {
    if (this.path === null) return;
    const data: Persisted = {
      queues: Object.fromEntries(this.queues),
      requests: Object.fromEntries(this.requests),
      seq: Object.fromEntries(this.seqs),
    };
    try {
      const tmp = `${this.path}.tmp`;
      writeFileSync(tmp, JSON.stringify(data));
      renameSync(tmp, this.path);
    } catch (err) {
      this.deps.logger.warn({ err }, 'server-queue: could not write the queue');
    }
  }
}
