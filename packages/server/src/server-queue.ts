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
// Every message for an online host goes through it. A message handed to the host
// stays here, marked sent, until the host acknowledges it: until then it is this
// queue's own message in flight, and the chat reads running from it.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { ChatInputEvent, WireEvent } from '@patch/wire';
import type { ChatRegistry } from './chat-registry.js';
import { legacyActivity } from './chat-status.js';

interface QueueItem {
  localId: string;
  event: ChatInputEvent;
  queueSeq: number;
  surfaceId: string;
  /** Handed to the host, which has not acknowledged it yet: still this queue's message, in flight. */
  sent?: boolean;
  /** Announced to surfaces as waiting (`chat.queued`), so it is taken down when it goes. */
  shown?: boolean;
}

interface Persisted {
  queues: Record<string, QueueItem[]>;
  seq: Record<string, number>;
}

export interface ServerQueueDeps {
  chats: Pick<ChatRegistry, 'get' | 'factsOf'>;
  /** Send a frame to one host (buffered by the link while it is offline). */
  sendTo: (hostId: string, surfaceId: string, event: WireEvent) => void;
  isOnline: (hostId: string) => boolean;
  /** Put a frame through the same pipeline a host's own frame takes, so surfaces and observers see it. */
  inject: (event: WireEvent) => void;
  /** The work this queue owes a chat changed outside a host frame (a message cancelled). */
  onOwedChange?: (chatId: string) => void;
  dataDir?: string;
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
}

export class ServerQueue {
  private queues = new Map<string, QueueItem[]>();
  private seqs = new Map<string, number>();
  private readonly path: string | null;

  constructor(private readonly deps: ServerQueueDeps) {
    this.path = deps.dataDir ? join(deps.dataDir, 'server-queue.json') : null;
    this.load();
  }

  /** Announce what was restored from disk, so observers and later surfaces know about it. */
  restore(): void {
    for (const [chatId, items] of this.queues) {
      for (const item of items) {
        // What was in flight may not have landed: it goes again, and the host answers a duplicate.
        delete item.sent;
        this.announce(chatId, item);
      }
    }
  }

  /** True when this chat has messages waiting (not yet handed to the host). */
  hasWaiting(chatId: string): boolean {
    return this.queues.get(chatId)?.some((i) => !i.sent) === true;
  }

  /** The queue owes the chat work: a message waiting, or one in flight to the host. */
  owes(chatId: string): boolean {
    return (this.queues.get(chatId)?.length ?? 0) > 0;
  }

  /**
   * A surface sent a message. Returns true when the server took it (and
   * acknowledged it); false when it goes to the host on another road (an
   * offline host holds it in its inbox; an open question takes it as the answer).
   * A message for a chat with nothing running goes straight on, as sent.
   */
  enqueue(surfaceId: string, event: ChatInputEvent): boolean {
    const chat = this.deps.chats.get(event.chatId);
    if (!chat || !this.deps.isOnline(chat.hostId) || this.asking(event.chatId)) return false;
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
    const item: QueueItem = { localId: event.localId, event, queueSeq, surfaceId };
    const items = this.queues.get(event.chatId) ?? [];
    const goesNow = items.length === 0 && !this.busy(this.activityOf(event.chatId));
    items.push(item);
    this.queues.set(event.chatId, items);
    if (goesNow) this.hand(chat.hostId, event.chatId, item);
    this.save();
    if (item.sent) this.deps.onOwedChange?.(event.chatId);
    else {
      // Waiting here: the server acknowledges it. One sent on is acknowledged by the host.
      this.ack(surfaceId, event);
      this.announce(event.chatId, item);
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
        for (const item of items) delete item.sent;
      }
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
    this.save();
    this.deps.onOwedChange?.(chatId);
    const host = this.deps.chats.get(chatId)?.hostId;
    if (host !== undefined) this.hostFactsChanged(chatId, host);
  }

  /** A question is open on the chat: the turn is blocked in it and cannot pull. */
  private asking(chatId: string): boolean {
    return this.deps.chats.factsOf(chatId)?.host.requests.some((r) => r.question) === true;
  }

  /**
   * The host's facts for a chat changed. A turn that started ends the release
   * guard. Waiting messages go to a host that can take them: all of them to a
   * chat blocked in a question, which a message answers (spec/02 § Questions are
   * not approvals), the next one to a chat with nothing running.
   */
  hostFactsChanged(chatId: string, hostId: string): void {
    const activity = this.activityOf(chatId);
    if (!this.hasWaiting(chatId) || !this.deps.isOnline(hostId)) return;
    if (this.asking(chatId)) this.handOver(chatId, hostId);
    else if (!this.busy(activity, chatId)) this.release(chatId, hostId);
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
    const waiting = items?.filter((i) => !i.sent) ?? [];
    if (!items || waiting.length === 0) return [];
    const rest = items.filter((i) => i.sent);
    if (rest.length === 0) this.queues.delete(chatId);
    else this.queues.set(chatId, rest);
    this.save();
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
    if (items.length === 0) this.deps.onOwedChange?.(chatId);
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
   * A surface pressed send now on a waiting message. True when it was ours.
   * The running turn is stopped; when the chat goes idle the queue drains in
   * order, so nothing is reordered.
   */
  promote(chatId: string, localId: string, surfaceId: string): boolean {
    const items = this.queues.get(chatId);
    if (!items?.some((i) => i.localId === localId && !i.sent)) return false;
    const host = this.deps.chats.get(chatId)?.hostId;
    if (host !== undefined)
      this.deps.sendTo(host, surfaceId, { type: 'chat.stop_request', chatId });
    return true;
  }

  /**
   * What the chat is doing apart from this queue. The registry's own reading
   * counts what the queue owes as running, which must not hold back a release.
   */
  private activityOf(chatId: string): string | undefined {
    const facts = this.deps.chats.factsOf(chatId);
    return facts ? legacyActivity(facts) : undefined;
  }

  /** A turn is running, or a message handed to the host has not landed yet. */
  private busy(activity: string | undefined, chatId?: string): boolean {
    return (
      activity === 'running' ||
      activity === 'awaiting-permission' ||
      (chatId !== undefined && this.queues.get(chatId)?.some((i) => i.sent) === true)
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
    if (this.hand(host, chatId, item)) this.save();
  }

  /** Send a message to the host. It stays here, in flight, until the host acknowledges it. */
  private hand(host: string, chatId: string, item: QueueItem): boolean {
    try {
      this.deps.sendTo(host, item.surfaceId, item.event);
    } catch (err) {
      // Not on the server's disk, so not handed over: it stays queued.
      this.deps.logger.error(
        { chatId, err },
        'server-queue: could not hand a message over; it stays queued',
      );
      return false;
    }
    if (item.shown) {
      this.deps.inject({ type: 'chat.dequeued', chatId, localId: item.localId, reason: 'running' });
    }
    item.sent = true;
    return true;
  }

  private clear(chatId: string): void {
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
    this.deps.onOwedChange?.(chatId);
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
    item.shown = true;
    this.deps.inject({
      type: 'chat.queued',
      chatId,
      localId: item.localId,
      message: item.event.message,
      queueSeq: item.queueSeq,
      ...(item.event.afterTurn ? { ownTurn: true } : {}),
    });
  }

  private load(): void {
    if (this.path === null || !existsSync(this.path)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as Persisted;
      this.queues = new Map(Object.entries(parsed.queues ?? {}));
      this.seqs = new Map(Object.entries(parsed.seq ?? {}));
    } catch (err) {
      // NO FALLBACK: say so, then start empty rather than guess at a damaged file.
      this.deps.logger.warn({ err }, 'server-queue: could not read the queue; starting empty');
    }
  }

  private save(): void {
    if (this.path === null) return;
    const data: Persisted = {
      queues: Object.fromEntries(this.queues),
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
