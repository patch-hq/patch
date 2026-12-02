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
// It only takes a message when it can decide for it: the mode is on, the host
// is online and says it takes queued messages from the server, and the chat is
// busy. Anything else goes straight to the host as before, which keeps its own
// queue for the messages it starts itself (a goal resubmit, a self-wake).

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { ChatInputEvent, WireEvent } from '@patch/wire';
import type { ChatRegistry } from './chat-registry.js';
import { legacyActivity } from './chat-status.js';

/** A release the host never started on is not waited on for ever. */
export const RELEASE_GUARD_MS = 10_000;

interface QueueItem {
  localId: string;
  event: ChatInputEvent;
  queueSeq: number;
  surfaceId: string;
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
  /** Does this host take queued messages from the server? */
  hostSupports: (hostId: string) => boolean;
  /** Put a frame through the same pipeline a host's own frame takes, so surfaces and observers see it. */
  inject: (event: WireEvent) => void;
  /** The work this queue owes a chat changed outside a host frame (a message cancelled). */
  onOwedChange?: (chatId: string) => void;
  dataDir?: string;
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  now?: () => number;
}

const DELIVERED_PER_CHAT = 64;

export class ServerQueue {
  private queues = new Map<string, QueueItem[]>();
  private seqs = new Map<string, number>();
  /** Chats whose next message was just handed to the host; it has not reported `running` yet. */
  private readonly releasing = new Map<string, number>();
  private readonly guardTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * Message ids this queue handed to the host (or the host said it holds), newest
   * last. A surface that did not see the acknowledgement sends the message again;
   * if the queue took it as new it would wait for a turn that is not coming.
   */
  private readonly delivered = new Map<string, string[]>();
  private readonly path: string | null;
  private readonly now: () => number;

  constructor(private readonly deps: ServerQueueDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.path = deps.dataDir ? join(deps.dataDir, 'server-queue.json') : null;
    this.load();
  }

  /** Announce what was restored from disk, so observers and later surfaces know about it. */
  restore(): void {
    for (const [chatId, items] of this.queues) {
      for (const item of items) this.announce(chatId, item);
    }
  }

  /** True when this chat has messages waiting in the server queue. */
  hasWaiting(chatId: string): boolean {
    return (this.queues.get(chatId)?.length ?? 0) > 0;
  }

  /**
   * Work this queue owes the chat: a message waiting, or one just handed to its
   * host that has not started yet. The server reads it as the chat still
   * running between turns (spec/12 § Chat status).
   */
  owes(chatId: string): boolean {
    if (this.hasWaiting(chatId)) return true;
    const since = this.releasing.get(chatId);
    return since !== undefined && this.now() - since <= RELEASE_GUARD_MS;
  }

  /**
   * A surface sent a message. Returns true when the server took it into the
   * queue (and acknowledged it); false when it should go to the host as usual.
   */
  enqueueIfBusy(surfaceId: string, event: ChatInputEvent): boolean {
    if (!this.takes(event)) return false;
    if (this.asking(event.chatId)) return false;
    if (this.delivered.get(event.chatId)?.includes(event.localId)) {
      // Already with the host: only the acknowledgement was missed.
      this.ack(surfaceId, event);
      return true;
    }
    const existing = this.queues.get(event.chatId)?.find((i) => i.localId === event.localId);
    if (existing) {
      // A redelivery from a surface that did not see the acknowledgement.
      this.ack(surfaceId, event);
      return true;
    }
    if (!this.busy(event.chatId, this.activityOf(event.chatId)) && !this.hasWaiting(event.chatId)) {
      return false;
    }
    const queueSeq = (this.seqs.get(event.chatId) ?? 0) + 1;
    this.seqs.set(event.chatId, queueSeq);
    const item: QueueItem = { localId: event.localId, event, queueSeq, surfaceId };
    const items = this.queues.get(event.chatId) ?? [];
    items.push(item);
    this.queues.set(event.chatId, items);
    this.save();
    this.ack(surfaceId, event);
    this.announce(event.chatId, item);
    return true;
  }

  /**
   * The hub handed a message straight to an idle host: the next one must queue
   * behind it. Only a message this queue would itself hold counts — a side
   * branch, voice-device, offline-host or unsupported-host message starts no
   * turn on the chat's main line, so nothing would ever release what queued
   * behind it.
   */
  noteForwarded(event: ChatInputEvent): void {
    if (!this.takes(event)) return;
    this.markReleasing(event.chatId);
  }

  /**
   * A message was just handed to the host and its turn has not started. The chat reads
   * as still running for the guard's length; and because nothing else says when the guard
   * ends (a host that already had the turn answers with no new state), the status is
   * worked out again the moment it does, so a settled turn never keeps reading running.
   */
  private markReleasing(chatId: string): void {
    this.releasing.set(chatId, this.now());
    const old = this.guardTimers.get(chatId);
    if (old) clearTimeout(old);
    const timer = setTimeout(() => {
      this.guardTimers.delete(chatId);
      this.deps.onOwedChange?.(chatId);
      // A message left waiting with nothing running (its release was missed:
      // the idle report it waited for came before it was queued) goes now.
      const chat = this.deps.chats.get(chatId);
      if (
        chat !== undefined &&
        this.hasWaiting(chatId) &&
        !this.busy(chatId, this.activityOf(chatId))
      ) {
        this.release(chatId, chat.hostId);
      }
    }, RELEASE_GUARD_MS + 100);
    timer.unref?.();
    this.guardTimers.set(chatId, timer);
  }

  /** Is this a message the server queue decides for (rather than the host)? */
  private takes(event: ChatInputEvent): boolean {
    if (event.branchId !== undefined || event.source !== undefined) return false;
    const chat = this.deps.chats.get(event.chatId);
    if (!chat) return false;
    return this.deps.isOnline(chat.hostId) && this.deps.hostSupports(chat.hostId);
  }

  /**
   * Look at a frame from a host before anything else does. Returns the frame
   * to pass on. The chat's own status comes from the registry's facts, and
   * `hostFactsChanged` is told when they change.
   */
  gate(event: WireEvent): WireEvent {
    if (event.type === 'host.offline') {
      for (const [chatId] of this.releasing) {
        if (this.deps.chats.get(chatId)?.hostId === event.hostId) this.releasing.delete(chatId);
      }
      return event;
    }
    // The host has this message (it recorded it, or answered that it already
    // had it): what the queue still holds of it is not owed any more. Without
    // this a message that reached the host another way (a surface sending it
    // again after a restart) would be released a second time, or never, and
    // the chat would read running with nothing left to do.
    if (
      (event.type === 'chat.message' && event.role === 'user') ||
      (event.type === 'chat.input_ack' && typeof event.forSurfaceId !== 'string')
    ) {
      const localId = event.localId;
      if (typeof localId === 'string') this.hostHas(event.chatId, localId);
      return event;
    }
    if (event.type === 'chat.state' && event.status !== undefined && event.status !== 'active') {
      this.clear(event.chatId);
    }
    return event;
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
    if (activity === 'running') this.releasing.delete(chatId);
    if (!this.hasWaiting(chatId) || !this.deps.isOnline(hostId)) return;
    if (this.asking(chatId)) this.handOver(chatId, hostId);
    else if (!this.busy(chatId, activity)) this.release(chatId, hostId);
  }

  private noteDelivered(chatId: string, localId: string): void {
    const ids = this.delivered.get(chatId) ?? [];
    if (!ids.includes(localId)) ids.push(localId);
    while (ids.length > DELIVERED_PER_CHAT) ids.shift();
    this.delivered.set(chatId, ids);
  }

  /** A message the host already holds is dropped from the queue's waiting list. */
  private hostHas(chatId: string, localId: string): void {
    this.noteDelivered(chatId, localId);
    const items = this.queues.get(chatId);
    const at = items?.findIndex((i) => i.localId === localId) ?? -1;
    if (!items || at < 0) return;
    items.splice(at, 1);
    if (items.length === 0) this.queues.delete(chatId);
    this.save();
    this.deps.inject({ type: 'chat.dequeued', chatId, localId, reason: 'running' });
    if (items.length === 0) this.deps.onOwedChange?.(chatId);
  }

  /** Messages waiting for a blocked question are answers too; hand them over in order. */
  private handOver(chatId: string, host: string): void {
    const items = this.queues.get(chatId) ?? [];
    let handed = 0;
    for (const item of items) {
      try {
        this.deps.sendTo(host, item.surfaceId, item.event);
      } catch (err) {
        // Not on the server's disk, so not handed over: the rest stay queued.
        this.deps.logger.error(
          { chatId, err },
          'server-queue: could not hand a message over; it stays queued',
        );
        break;
      }
      this.deps.inject({ type: 'chat.dequeued', chatId, localId: item.localId, reason: 'running' });
      handed += 1;
    }
    if (handed === items.length) {
      if (this.queues.delete(chatId)) this.save();
    } else if (handed > 0) {
      items.splice(0, handed);
      this.save();
    }
  }

  /** The host asked, at a tool boundary: everything waiting for this chat, oldest first. */
  pull(chatId: string): ChatInputEvent[] {
    const items = this.queues.get(chatId);
    if (!items || items.length === 0) return [];
    this.queues.delete(chatId);
    this.save();
    return items.map((i) => i.event);
  }

  /** A surface cancelled a waiting message. True when it was ours. */
  unqueue(chatId: string, localId: string): boolean {
    const items = this.queues.get(chatId);
    const at = items?.findIndex((i) => i.localId === localId) ?? -1;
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
    const item = this.queues.get(chatId)?.find((i) => i.localId === localId);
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
    if (!items?.some((i) => i.localId === localId)) return false;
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

  private busy(chatId: string, activity: string | undefined): boolean {
    if (activity === 'running' || activity === 'awaiting-permission') return true;
    const since = this.releasing.get(chatId);
    if (since === undefined) return false;
    if (this.now() - since > RELEASE_GUARD_MS) {
      this.releasing.delete(chatId);
      return false;
    }
    return true;
  }

  private release(chatId: string, hostHint: string | null): void {
    const items = this.queues.get(chatId);
    const item = items?.[0];
    if (!items || !item) return;
    const host = hostHint;
    if (host === null || !this.deps.isOnline(host)) {
      // Nothing is lost: it stays queued and goes when the chat next reports idle.
      this.deps.logger.warn({ chatId }, 'server-queue: host not reachable; message stays queued');
      return;
    }
    try {
      this.deps.sendTo(host, item.surfaceId, item.event);
    } catch (err) {
      // Not on the server's disk, so not released: it stays queued for the next idle.
      this.deps.logger.error(
        { chatId, err },
        'server-queue: could not hand a message over; it stays queued',
      );
      return;
    }
    items.shift();
    this.noteDelivered(chatId, item.localId);
    if (items.length === 0) this.queues.delete(chatId);
    this.save();
    this.markReleasing(chatId);
    this.deps.inject({ type: 'chat.dequeued', chatId, localId: item.localId, reason: 'running' });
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
