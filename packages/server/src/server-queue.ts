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
  /**
   * Chats with an AskUserQuestion on screen, by request id. The turn is blocked
   * inside the question, so it never reaches a tool boundary: anything held here
   * would wait for a pull that cannot come. A message sent now IS the answer
   * (spec/02 § Questions are not approvals), and only the host can cancel the
   * question with it, so it must go there.
   */
  private readonly openQuestions = new Map<string, Set<string>>();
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
    if (this.openQuestions.has(event.chatId)) return false;
    const chat = this.deps.chats.get(event.chatId)!;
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
    if (
      !this.busy(event.chatId, this.activityOf(event.chatId, chat.activity)) &&
      !this.hasWaiting(event.chatId)
    ) {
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
        !this.busy(chatId, this.activityOf(chatId, chat.activity))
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
   * to pass on: the same one, or `null` to drop it.
   *
   * Runs after the chat registry's gate, so a `chat.state`'s `activity` is the
   * server's own reading of the chat, never a host's. A chat that goes idle
   * while it still has messages waiting is not finished, so the idle report
   * becomes `running` (the completion push and finished chats read idle as "done"),
   * and the next message is released. Its status already says running: the
   * registry counts what this queue owes (`owes`).
   */
  gate(event: WireEvent, fromHostId: string | null): WireEvent {
    if (event.type === 'host.offline') {
      for (const [chatId] of this.releasing) {
        if (this.deps.chats.get(chatId)?.hostId === event.hostId) this.releasing.delete(chatId);
      }
      return event;
    }
    if (event.type === 'chat.permission_request') {
      if (event.request.tool === 'AskUserQuestion')
        this.openQuestion(event.chatId, event.requestId, fromHostId);
      return event;
    }
    if (event.type === 'chat.permission_response') {
      if (event.chatId !== undefined && event.requestId !== undefined)
        this.closeQuestion(event.chatId, event.requestId);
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
    if (event.type !== 'chat.state') return event;
    const chatId = event.chatId;
    const activity = this.activityOf(chatId, event.activity);
    if (activity === 'idle' || (event.status !== undefined && event.status !== 'active')) {
      this.openQuestions.delete(chatId);
    }
    if (event.status !== undefined && event.status !== 'active') {
      this.clear(chatId);
      return event;
    }
    if (activity === 'running' || activity === 'awaiting-permission') {
      if (activity === 'running') this.releasing.delete(chatId);
      return event;
    }
    if (activity !== 'idle' || !this.hasWaiting(chatId)) return event;
    // A host that cannot be reached cannot be handed the message, and nothing
    // would ever turn a `running` report back into idle: report the truth and
    // let `hostOnline` send the message when the host returns.
    const reach = fromHostId ?? this.deps.chats.get(chatId)?.hostId ?? null;
    if (reach === null || !this.deps.isOnline(reach)) {
      this.deps.logger.warn({ chatId }, 'server-queue: host not reachable; message stays queued');
      return event;
    }
    // Defer the release: this frame has not been seen by the registry yet, and
    // the release looks the chat's host up.
    const host = fromHostId ?? this.deps.chats.get(chatId)?.hostId ?? null;
    queueMicrotask(() => this.release(chatId, host));
    return { ...event, activity: 'running' };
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

  private openQuestion(chatId: string, requestId: string, fromHostId: string | null): void {
    const ids = this.openQuestions.get(chatId) ?? new Set<string>();
    ids.add(requestId);
    this.openQuestions.set(chatId, ids);
    // Messages already waiting are answers too; hand them over in order. The
    // host queues them behind the blocked turn after cancelling the question.
    const host = fromHostId ?? this.deps.chats.get(chatId)?.hostId ?? null;
    if (host === null || !this.deps.isOnline(host)) return;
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

  private closeQuestion(chatId: string, requestId: string): void {
    const ids = this.openQuestions.get(chatId);
    if (!ids) return;
    ids.delete(requestId);
    if (ids.size === 0) this.openQuestions.delete(chatId);
  }

  /** A host attached: send the next message of every idle chat of its that was left waiting. */
  hostOnline(hostId: string): void {
    for (const chatId of [...this.queues.keys()]) {
      const chat = this.deps.chats.get(chatId);
      if (chat?.hostId !== hostId || this.busy(chatId, this.activityOf(chatId, chat.activity))) {
        continue;
      }
      this.release(chatId, hostId);
    }
  }

  /** A chat the queue believed busy is not (its host holds no turn for it): send what waits. */
  chatRecovered(chatId: string, hostId: string): void {
    const chat = this.deps.chats.get(chatId);
    if (!chat || !this.queues.has(chatId) || !this.deps.isOnline(hostId)) return;
    if (this.busy(chatId, this.activityOf(chatId, chat.activity))) return;
    this.release(chatId, hostId);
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
  private activityOf(chatId: string, fallback: string | undefined): string | undefined {
    const facts = this.deps.chats.factsOf(chatId);
    return facts ? legacyActivity(facts) : fallback;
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
