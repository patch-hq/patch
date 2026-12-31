// Takes a fired job and sees it through to a host: holds it behind a run window,
// a gate or a concurrency limit, sends it to the host the action names (keeping
// it while that host is away), and records the outcome from what the host
// reports back. A fire is one record in the fire store from the moment it is
// taken until it settles; this file asks `rules` what should happen to it and
// does what the answer needs.

import { join } from 'node:path';
import { monotonicFactory } from 'ulid';
import type { ChatStatusInfo, WireEvent } from '@patch/wire';
import { ensureChatId, type JobGateTestBody, type JobGateTestResult } from '@patch/wire/jobs';
import { isFinished, isLost } from '../chat-status.js';
import { defaultPromptText } from '../prompt-text.js';
import { Append } from './append.js';
import { FireBudget } from './budget.js';
import { keySlug, wireFor, withWebhookMark } from './build.js';
import { Deadlines } from './deadlines.js';
import type {
  DispatchResult,
  DispatcherOptions,
  JobConcurrencyCounts,
  JobQueueView,
} from './dispatch-types.js';
import { scopeOf, type LiveFire } from './fire.js';
import { FireStore, type Group } from './fire-store.js';
import { FireDir } from './fire-dir.js';
import { Gate, type GatePassed, type GateRecord } from './gate.js';
import { HeldFires } from './held.js';
import { HostOutage } from './host-outage.js';
import { readLegacyFires } from './legacy-import.js';
import { planFire, type PlanContext } from './plan.js';
import { Outcomes, type RunTrigger } from './outcomes.js';
import { queueView } from './queue-view.js';
import { heldByWindow, limitOf, nextState, scheduledTrigger, whyNotAfterCheck } from './rules.js';
import type { Job } from './types.js';

export type {
  DispatchResult,
  DispatcherOptions,
  JobConcurrencyCounts,
  JobQueueInFlightEntry,
  JobQueueView,
  JobQueueWaitingEntry,
} from './dispatch-types.js';

const PENDING_CAP_PER_JOB = 100;
const SURFACE = 'jobs-dispatcher';
/** How long the host has to answer before the fire is a dispatch-error. It does not run while the host is away. */
const ACK_TIMEOUT_MS = 20_000;
/** A backlog released into a host that has just come back goes out this many at a time, each answer releasing the next. */
const MAX_UNACKED_PER_HOST = 3;
/** A buffered fire counts as late — alerted, and labelled when it runs — past this. */
const LATE_AFTER_MS = 10 * 60_000;
/** How long a script nobody answered keeps listening for its result. */
const SCRIPT_LISTEN_MS = 30 * 24 * 60 * 60 * 1000;

type Key = string | null;

export class JobDispatcher {
  private readonly store: FireStore;
  private readonly deadlines: Deadlines;
  private readonly outage: HostOutage;
  private readonly outcomes: Outcomes;
  private readonly append: Append;
  private readonly plan: PlanContext;
  private readonly gate: Gate;
  private readonly budget: FireBudget;
  private readonly held: HeldFires;
  private readonly unsubscribe: Array<() => void> = [];
  private readonly nowMs: () => number;
  private readonly newId: () => string;
  /** What waits on the roster, one thing at a time, so what it decides is decided in order. */
  private chain: Promise<unknown> = Promise.resolve();
  private resuming = false;
  private closed = false;

  constructor(private readonly o: DispatcherOptions) {
    this.nowMs = o.nowMs ?? Date.now;
    this.newId = o.idGenerator ?? monotonicFactory();
    const promptText = o.promptText ?? defaultPromptText;
    const legacy = readLegacyFires(o.dataDir, o.logger, this.nowMs());
    this.store = new FireStore(join(o.dataDir, 'fires'), o.logger, legacy.fires, (id, item) =>
      this.lost(id, item),
    );
    legacy.retire();
    this.deadlines = new Deadlines(this.nowMs, (key) => this.due(key));
    this.outcomes = new Outcomes({
      logs: o.logs,
      logger: o.logger,
      nowMs: this.nowMs,
      jobs: o.jobs,
      dispatch: (job, payload, trigger) => this.dispatch(job, payload, trigger),
      slotFires: (chatId) =>
        this.store.slots.take(chatId).flatMap(([id]) => {
          const f = this.store.get(id);
          return f && f.state !== 'held' ? [f] : [];
        }),
      chatJob: (chatId) => o.chatStatus?.jobOf(chatId) ?? null,
    });
    for (const u of legacy.unimportable) {
      const why = `${u.dir}/${u.name} from an older build could not be imported (${u.error}); it was kept in ${u.dir}.migrated-*`;
      if (u.jobId === null) o.logger.error({ dir: u.dir, name: u.name }, `jobs: ${why}`);
      else this.outcomes.failed(u.jobId, u.trigger, why);
    }
    this.append = new Append({
      dir: join(o.dataDir, 'append'),
      nowMs: this.nowMs,
      chatStatus: (chatId) => o.chatStatus?.status(chatId),
      jobs: () => o.jobs?.list() ?? [],
      chatLive: (chatId) => this.chatLive(chatId),
    });
    this.plan = {
      newId: this.newId,
      nowMs: this.nowMs,
      autonomyPrompt: o.autonomyPrompt ?? ((): string => promptText('job.autonomy')),
      defaultModel: o.defaultModel ?? ((): undefined => undefined),
      append: this.append,
      chatLive: (chatId) => this.chatLive(chatId),
      chatHost: o.chatHost ?? ((): null => null),
    };
    this.budget = new FireBudget(o.logs, this.nowMs);
    this.gate = new Gate({
      outcomes: this.outcomes,
      logger: o.logger,
      nowMs: this.nowMs,
      newId: this.newId,
      deadlines: this.deadlines,
      ledger: new FireDir<GateRecord>(join(o.dataDir, 'gates'), o.logger, 'check in flight'),
      answerSlackMs: o.ackTimeoutMs ?? ACK_TIMEOUT_MS,
      hostOnline: (hostId) => o.hostLink.isOnline(hostId),
      hostName: o.hostName ?? ((hostId) => hostId),
      sendToHost: (event) => o.hostLink.send(SURFACE, event),
      passed: (job, payload, trigger, gated) => void this.afterCheck(job, payload, trigger, gated),
    });
    this.gate.recover((jobId) => o.jobs?.get(jobId) ?? null);
    this.outage = new HostOutage({
      logger: o.logger,
      nowMs: this.nowMs,
      timeZone: o.timeZone,
      lateAfterMs: o.lateAfterMs ?? LATE_AFTER_MS,
      onLate: o.onLate,
      onHostBack: o.onHostBack,
      store: this.store,
      deadlines: this.deadlines,
    });
    this.held = new HeldFires({
      store: this.store,
      deadlines: this.deadlines,
      outcomes: this.outcomes,
      logger: o.logger,
      jobs: o.jobs,
      nowMs: this.nowMs,
      newId: this.newId,
      dispatch: (job, payload, trigger) => this.dispatch(job, payload, trigger),
    });
    for (const f of this.store.takeRestored()) {
      if (f.state === 'unanswered')
        this.deadlines.set(`exec:${f.id}`, f.createdAt + SCRIPT_LISTEN_MS);
    }
    this.store.settleUnconfirmed((f) =>
      this.outcomes.unconfirmed(
        f,
        `unconfirmed across a restart: the fire was sent to host ${f.delivery.hostId ?? 'unknown'} but the server restarted before it answered`,
      ),
    );
    for (const host of this.store.waiting.keys()) this.outage.settle(host);
    this.held.arm();
    const { hostLink, chatStatus } = o;
    this.unsubscribe.push(
      hostLink.onStatus((s) => s === 'online' && this.resume()),
      hostLink.onHostStatus((hostId, status) => this.hostChanged(hostId, status)),
      hostLink.onHostForgotten?.((hostId) => this.hostForgotten(hostId)) ?? (() => undefined),
      hostLink.onEvent((event, fromHostId) => this.onHostEvent(event, fromHostId)),
    );
    this.unsubscribe.push(
      o.jobs?.onChange((e) => {
        if (e.type === 'updated' && limitOf(e.job) === undefined)
          this.enqueue(() => this.unlimit(e.job.id));
      }) ?? (() => undefined),
    );
    if (chatStatus) {
      this.unsubscribe.push(
        chatStatus.onStatus((e) => this.chatChanged(e.chatId, e.chatStatus)),
        chatStatus.onHostSynced((hostId) => this.hostSynced(hostId)),
      );
    }
    if (hostLink.status() === 'online') queueMicrotask(() => this.resume());
  }

  close(): void {
    this.closed = true;
    this.deadlines.close();
    for (const off of this.unsubscribe) off();
    this.unsubscribe.length = 0;
  }

  private due(key: string): void {
    const [kind = '', ...rest] = key.split(':');
    const id = rest.join(':');
    try {
      if (kind === 'ack') this.ackDue(id);
      else if (kind === 'exec') this.execExpired(id);
      else if (kind === 'gate') this.gate.timedOut(id);
      else if (kind === 'late') this.outage.settle(id === '' ? null : id);
      else if (kind === 'window') void this.held.release();
    } catch (err) {
      this.o.logger.error(
        { key, err: (err as Error).message },
        'jobs: a deadline could not be acted on',
      );
    }
  }

  private ackBound(f: LiveFire): number {
    const ack = this.o.ackTimeoutMs ?? ACK_TIMEOUT_MS;
    return f.delivery.kind === 'exec' ? f.delivery.timeoutMs + ack : ack;
  }

  /**
   * The host has not answered. It may have been frozen rather than gone, but its inbox keeps delivering what
   * it was sent, so the fire is not sent again: it is recorded as unconfirmed. A script keeps listening. A chat
   * keeps its slot, as one that landed does, until it reports itself finished: the host
   * may yet start it, and the next one sent beside it would break the limit.
   */
  private ackDue(id: string): void {
    const f = this.store.get(id);
    if (!f || f.state !== 'sent' || !this.hostOnline(f.delivery.hostId)) return;
    this.outcomes.unconfirmed(
      f,
      `no answer from host ${f.delivery.hostId ?? 'unknown'} within ${this.ackBound(f)}ms — the fire was sent but never confirmed`,
    );
    if (f.delivery.kind === 'exec') this.listenForResult(f);
    else {
      if (f.slot) this.store.update(f, { state: 'running' });
      else this.finish(f);
      if (f.delivery.sentAs === 'spawn')
        this.chatNotMade(f.delivery.chatId, 'the chat it was for was never confirmed by its host');
    }
    this.resume();
  }

  /** The host has said the chat exists: the inputs that waited for it go, in the order they came. */
  private chatMade(chatId: string): void {
    for (const [id] of this.store.waitingChat.take(chatId)) {
      const f = this.store.get(id);
      if (f?.state !== 'waiting_chat') continue;
      const intoOwnChat = this.store.slots.take(chatId).some(([, i]) => i.jobId === f.jobId);
      this.launch(f, { landed: true, takeSlot: !intoOwnChat });
    }
  }

  /** The chat will not be made as asked, so what waited for it cannot go, and says so. */
  private chatNotMade(chatId: string, why: string): void {
    for (const [id] of this.store.waitingChat.take(chatId)) {
      const f = this.store.get(id);
      if (f?.state !== 'waiting_chat') continue;
      this.outcomes.writeRun(f, { status: 'dispatch-error', error: why });
      this.finish(f);
    }
  }

  /** A script whose answer did not come in time stays on record for a late result. */
  private listenForResult(f: LiveFire): void {
    this.clearDeadlines(f.id);
    this.store.update(f, { state: 'unanswered', slot: false });
    this.deadlines.set(`exec:${f.id}`, f.createdAt + SCRIPT_LISTEN_MS);
    if (f.slot) this.drain(scopeOf(f));
  }

  private execExpired(id: string): void {
    const f = this.store.get(id);
    if (f?.state === 'unanswered') this.store.remove(f);
  }

  /** The ack window is not counted while the host is away; it starts again when the host is back. */
  private hostChanged(hostId: string, status: 'online' | 'offline'): void {
    for (const [id] of this.store.sent.take(hostId)) {
      const f = this.store.get(id);
      if (f?.state !== 'sent') continue;
      if (status === 'offline') this.deadlines.clear(`ack:${id}`);
      else this.deadlines.set(`ack:${id}`, this.nowMs() + this.ackBound(f));
    }
  }

  private clearDeadlines(id: string): void {
    for (const kind of ['ack', 'exec']) this.deadlines.clear(`${kind}:${id}`);
  }

  private onHostEvent(event: WireEvent, fromHostId: string | null): void {
    if (event.type === 'chat.spawned') {
      this.landed(this.takeSent({ chatId: event.chatId }), event.chatId);
      this.chatMade(event.chatId);
    } else if (event.type === 'chat.input_ack')
      this.landed(this.takeSent({ localId: event.localId }), event.chatId);
    else if (event.type === 'job.exec_result') this.scriptResult(event);
    else if (event.type === 'chat.error') {
      // An input names the message it refused; a spawn's refusal names its chat.
      const f = this.takeSent(
        event.rejectedLocalId !== undefined
          ? { localId: event.rejectedLocalId }
          : { chatId: event.chatId },
      );
      if (!f) {
        // The server's own refusal of something this dispatcher asked is not the chat failing.
        if (event.forSurfaceId === SURFACE) {
          this.o.logger.warn(
            { chatId: event.chatId, code: event.error.code },
            'jobs: the server refused a request of the dispatcher',
          );
          return;
        }
        // No fire waiting means it was already settled `ok`: the host accepted it and the chat has failed since.
        this.outcomes.chatFailed(event.chatId, event.error, fromHostId);
        return;
      }
      if (this.sentAgain(f)) return;
      this.outcomes.hostRefused(f, event.error, fromHostId);
      this.finish(f);
      if (f.delivery.kind === 'chat' && f.delivery.sentAs === 'spawn')
        this.chatNotMade(
          event.chatId,
          `the chat it was for was refused: ${event.error.code}: ${event.error.message}`,
        );
    }
  }

  /**
   * A message refused because its chat is gone from the host, which a fire that can make the chat now does. It
   * takes a new `localId`: the chat's record holds the old one as not sent.
   */
  private sentAgain(f: LiveFire): boolean {
    const d = f.delivery;
    if (d.kind !== 'chat' || d.sentAs !== 'input' || d.create === undefined) return false;
    if (this.o.chatExists?.(d.chatId) !== false) return false;
    this.o.logger.warn(
      { jobId: f.jobId, fireId: f.id, chatId: d.chatId, hostId: d.hostId },
      'jobs: the host no longer has the chat, making it again for the fire',
    );
    this.enqueue(async () => {
      const seqs = await this.o.chatsReady?.([d.chatId]);
      if (this.store.get(f.id) === undefined) return;
      this.launch(
        { ...f, delivery: { ...d, localId: `${d.localId}-again` } },
        { takeSlot: f.slot, nextSeq: seqs?.get(d.chatId) },
      );
    });
    return true;
  }

  private scriptResult(event: Extract<WireEvent, { type: 'job.exec_result' }>): void {
    if (this.gate.answer(event)) return;
    const f = this.store.get(event.fireId);
    if (!f || f.state === 'held' || f.delivery.kind !== 'exec') return;
    if (f.state === 'sent') {
      this.outcomes.scriptAnswered(f, event);
      this.resume();
    } else {
      this.outcomes.lateScriptResult(event, f);
    }
    this.finish(f);
  }

  private takeSent(by: { chatId: string } | { localId: string }): LiveFire | null {
    const id = this.store.findSent(by);
    const f = id === undefined ? undefined : this.store.get(id);
    if (!f || f.state !== 'sent') return null;
    this.deadlines.clear(`ack:${f.id}`);
    this.resume();
    return f;
  }

  private landed(f: LiveFire | null, chatId: string): void {
    if (!f) return;
    if (f.slot) this.store.update(f, { state: 'running' });
    else this.store.remove(f);
    this.outcomes.writeRun(f, { status: 'ok', chatId });
  }

  private finish(f: LiveFire): void {
    this.clearDeadlines(f.id);
    this.store.remove(f);
    if (f.slot) this.drain(scopeOf(f));
  }

  /** A fire whose record could not be read is gone from the indexes: its place in line is free. */
  private lost(id: string, item: { jobId: string; scope: string; trigger: RunTrigger }): void {
    this.clearDeadlines(id);
    this.outcomes.failed(
      item.jobId,
      item.trigger,
      `the record of fire ${id} could not be read, so the fire was dropped`,
    );
    this.resume();
  }

  counts(jobId: string): JobConcurrencyCounts {
    const { slots, queued } = this.store.job(jobId);
    return { inFlight: slots, queued };
  }

  queue(jobId: string): JobQueueView {
    return queueView(this.store, jobId);
  }

  private hostOnline(hostId: Key): boolean {
    return hostId !== null
      ? this.o.hostLink.isOnline(hostId)
      : this.o.hostLink.status() === 'online';
  }

  private releaseSlot(f: LiveFire): void {
    if (f.state === 'running') this.store.remove(f);
    else this.store.update(f, { slot: false });
    this.drain(scopeOf(f));
  }

  /** A held slot lasts until a status says its chat has finished. */
  private chatChanged(chatId: string, status: ChatStatusInfo | undefined): void {
    if (isFinished(status)) this.releaseChat(chatId, isLost(status));
  }

  private releaseChat(chatId: string, lost: boolean): void {
    const f = this.store.get(this.store.slots.take(chatId, 1)[0]?.[0] ?? '');
    if (!f || f.state === 'held') return;
    // A chat gone from its host ends what landed in it; what was only sent is settled by the host's answer.
    if (lost && f.state === 'sent') return;
    this.releaseSlot(f);
  }

  /** A host was removed from the account: its chats will never report again, so every slot they held is released. */
  private hostForgotten(hostId: string): void {
    for (const id of this.store.slotsOnHost(hostId)) {
      const f = this.store.get(id);
      if (!f || f.state === 'held') continue;
      this.o.logger.warn(
        { jobId: f.jobId, fireId: id, hostId },
        'jobs: host removed, its slot released',
      );
      if (f.state === 'sent') this.finish(f);
      else this.releaseSlot(f);
    }
  }

  /** A host's chats are known again after a restart: each slot it held across the restart is decided once, on the status the chat has now. */
  private hostSynced(hostId: string): void {
    const chats = this.store.takeRestoredOn(hostId).flatMap((id) => {
      const f = this.store.get(id);
      return f && f.state !== 'held' && f.delivery.kind === 'chat' ? [f.delivery.chatId] : [];
    });
    if (chats.length === 0) return;
    this.enqueue(async () => {
      await this.o.chatsReady?.(chats);
      for (const chatId of chats) this.chatChanged(chatId, this.o.chatStatus?.status(chatId));
    });
  }

  /** Resolves once everything asked of the roster so far, and what it asked in turn, has run. */
  async settled(): Promise<void> {
    let seen: Promise<unknown>;
    do {
      seen = this.chain;
      await seen;
    } while (seen !== this.chain);
  }

  private enqueue(work: () => Promise<void>): void {
    if (this.closed) return;
    this.chain = this.chain
      .then(work)
      .catch((err) =>
        this.o.logger.error({ err: (err as Error).message }, 'jobs: could not release'),
      );
  }

  /** A host is back or has answered: what waited on a host, and what waited on a slot, is looked at again. */
  private resume(): void {
    if (this.resuming) return;
    this.resuming = true;
    this.enqueue(async () => {
      this.resuming = false;
      for (const host of this.store.waiting.keys()) {
        if (this.hostOnline(host)) await this.releaseWaiting(host);
      }
      for (const scope of this.store.queued.keys() as string[]) await this.drainScope(scope);
    });
  }

  private drain(scope: string): void {
    this.enqueue(() => this.drainScope(scope));
  }

  private roomOn(host: Key): boolean {
    return this.store.unacked.size(host) < (this.o.maxUnackedPerHost ?? MAX_UNACKED_PER_HOST);
  }

  /**
   * The first of a group's key that may go now, once the roster has answered for its chat. Strictly FIFO: if
   * the oldest fire may not go the answer is none, and nothing behind it is reached past.
   */
  private async front(
    group: Group,
    key: Key,
    may: () => boolean,
  ): Promise<{ f: LiveFire; nextSeq: number | undefined } | undefined> {
    for (;;) {
      const id = may() ? group.take(key, 1)[0]?.[0] : undefined;
      if (id === undefined) return undefined;
      const f = this.store.get(id) as LiveFire | undefined;
      if (f === undefined) continue;
      const chatId = f.delivery.kind === 'chat' ? f.delivery.chatId : undefined;
      const seqs = await this.o.chatsReady?.(chatId === undefined ? [] : [chatId]);
      if (may() && group.take(key, 1)[0]?.[0] === id) {
        const now = this.store.get(id) as LiveFire | undefined;
        return now && { f: now, nextSeq: chatId === undefined ? undefined : seqs?.get(chatId) };
      }
    }
  }

  /** A job saved without a limit: what queued under the old one would wait for a slot release that never comes, so it all goes. */
  private async unlimit(jobId: string): Promise<void> {
    if (this.store.queuedOfJob.size(jobId) === 0) return;
    this.store.clearLimit(jobId);
    for (const scope of new Set(this.store.queuedOfJob.take(jobId).map(([, i]) => i.scope))) {
      await this.drainScope(scope);
    }
  }

  /** Releases a scope's queue while it has room. With no limit nothing holds it back: the limit was removed from the job. */
  private async drainScope(scope: string): Promise<void> {
    const may = (): boolean => {
      const { limit, slots } = this.store.scope(scope);
      const head = this.store.queued.take(scope, 1)[0]?.[1];
      return (
        slots < (limit ?? Number.POSITIVE_INFINITY) &&
        !!head &&
        this.hostOnline(head.hostId) &&
        this.roomOn(head.hostId)
      );
    };
    for (
      let next = await this.front(this.store.queued, scope, may);
      next;
      next = await this.front(this.store.queued, scope, may)
    ) {
      this.launch(next.f, { nextSeq: next.nextSeq });
    }
  }

  /** Sends what waited for a host that was away, once the host is back. */
  private async releaseWaiting(host: Key): Promise<void> {
    const may = (): boolean => this.hostOnline(host) && this.roomOn(host);
    for (
      let next = await this.front(this.store.waiting, host, may);
      next;
      next = await this.front(this.store.waiting, host, may)
    ) {
      const { f, nextSeq } = next;
      const { limit, queued, slots } = this.store.scope(scopeOf(f));
      // A host that has been down all morning has a backlog, and releasing it unchecked is the stampede the
      // limit exists to stop: an over-limit fire moves into the job's queue rather than going out.
      if (
        nextState({ limit, queued, inFlight: slots, intoOwnChat: false, hostOnline: true }) ===
        'queue'
      ) {
        this.queued(
          this.store.update(f, { state: 'queued', ...(limit !== undefined ? { limit } : {}) }),
        );
      } else {
        const late = this.outage.isLate(f.createdAt) ? this.outage.dueText(f.createdAt) : undefined;
        this.launch(f, { restamp: true, late, nextSeq });
      }
    }
    this.outage.settle(host);
  }

  private queued(f: LiveFire): void {
    this.outcomes.waiting('queued', f);
    this.o.logger.info(
      { jobId: f.jobId, fireId: f.id, concurrency: f.limit },
      'jobs: at concurrency limit, queued the fire',
    );
  }

  /** Is the chat there to message: the roster has it, or a spawn for it is on its way. */
  private chatLive(chatId: string): boolean {
    return (this.o.chatExists?.(chatId) ?? false) || this.store.findSent({ chatId }) !== undefined;
  }

  /**
   * Builds the frame for a fire from what is true now, sends it, takes its slot and waits for the host's answer.
   * `fresh` is a fire not yet in the store; `takeSlot: false` sends without taking one, for a fire delivering
   * into a chat this job already holds a slot on.
   */
  private launch(
    f: LiveFire,
    opts: {
      fresh?: boolean;
      takeSlot?: boolean;
      restamp?: boolean;
      late?: string | undefined;
      landed?: boolean;
      nextSeq?: number | undefined;
    } = {},
  ): ReturnType<typeof wireFor> | null {
    const { hostLink, chatModel, chatStatus } = this.o;
    const d = f.delivery;
    const event = wireFor(withWebhookMark(f, this.o.jobs?.get(f.jobId) ?? undefined), {
      chatKnown: d.kind === 'chat' && (opts.landed === true || this.chatLive(d.chatId)),
      nextSeq: opts.nextSeq,
      lateDue: opts.late,
      promptText: this.o.promptText ?? defaultPromptText,
    });
    // An input can reach a chat only once the host has made it, and the spawn and the input travel by different ways.
    if (
      event.type === 'chat.input' &&
      opts.landed !== true &&
      this.store.findSent({ chatId: event.chatId }) !== undefined
    ) {
      const waiting = { ...f, state: 'waiting_chat' } as const;
      if (opts.fresh) {
        this.store.add(waiting);
        this.outcomes.waiting('queued', f);
      } else this.store.update(f, waiting);
      return null;
    }
    // A job's model belongs to the job: editing it must reach the durable chats it already owns. The switch
    // rides ahead of the input so the input's turn runs on the new model.
    if (
      event.type === 'chat.input' &&
      d.kind === 'chat' &&
      d.actionType === 'continue' &&
      d.model !== undefined
    ) {
      const current = chatModel?.(event.chatId) ?? null;
      if (current !== null && current !== d.model) {
        hostLink.send(SURFACE, {
          type: 'chat.model_request',
          chatId: event.chatId,
          model: d.model,
        });
      }
    }
    // Before the chat can say anything, so its first post has somewhere to go.
    if (d.kind === 'chat' && d.appItem !== undefined) this.tie(f.jobId, d.appItem, d.chatId);
    hostLink.send(SURFACE, event);
    if (event.type === 'chat.spawn_request' && event.chatId !== undefined) {
      chatStatus?.expectSpawn(event.chatId, { jobId: f.jobId, owesFirstTurn: !!event.prompt });
    }
    const now = this.nowMs();
    const limit = opts.fresh ? f.limit : this.store.scope(scopeOf(f)).limit;
    const slot = opts.takeSlot !== false && limit !== undefined;
    const sent: LiveFire = {
      ...f,
      state: 'sent',
      slot,
      sentAt: now,
      ...(opts.restamp ? { createdAt: now } : {}),
      delivery:
        d.kind === 'chat'
          ? { ...d, sentAs: event.type === 'chat.spawn_request' ? 'spawn' : 'input' }
          : d,
    };
    if (opts.fresh) this.store.add(sent);
    else this.store.update(f, sent);
    this.deadlines.set(`ack:${f.id}`, now + this.ackBound(sent));
    return event;
  }

  /** The work goes ahead without its item: an app that was removed must not stop the job. */
  private tie(jobId: string, item: { app: string; id: string; title: string }, chatId: string) {
    try {
      this.o.tieItem?.(item, chatId);
    } catch (err) {
      this.o.logger.error(
        { jobId, chatId, app: item.app, err: (err as Error).message },
        "jobs: the chat could not be tied to the app's item",
      );
    }
  }

  /**
   * Dispatch one fire and own its run entry: nothing is written here except `buffered` (the host is down, the
   * fire is kept against it) and `queued`. `ok` and `dispatch-error` are written when the host answers.
   */
  async dispatch(job: Job, payload: unknown, trigger: RunTrigger): Promise<DispatchResult> {
    // The run window comes before even the gate: a fire outside it costs nothing but a file. The clock's
    // own fires are not kept: another comes at the next tick, and a night's worth released together at
    // dawn would trip the fire budget and switch the job off.
    if (heldByWindow(job, trigger, this.nowMs())) {
      if (scheduledTrigger(trigger)) return { status: 'rejected', id: this.newId() };
      return this.held.hold(job, payload, trigger);
    }
    // A scheduled fire of a job with a check, when the job is already at its limit: asking the check
    // would only end in a queued fire for a tick that comes again anyway.
    if (job.gate && scheduledTrigger(trigger) && this.atRunLimit(job, payload)) {
      this.outcomes.gateSkipped(job, trigger, payload, 'Already running');
      return { status: 'rejected', id: this.newId() };
    }
    const over = this.budget.spend(job);
    if (over !== null) return this.switchOff(job, payload, trigger, over);
    if (job.gate) return this.gate.ask(job.gate, job, payload, trigger);
    return this.fire(job, payload, trigger);
  }

  /**
   * Would a fire of this job queue behind its limit right now, going by the payload alone? A queue or
   * chat key that needs the check's own answer cannot be known before asking, so it is not skipped.
   */
  private atRunLimit(job: Job, payload: unknown): boolean {
    const limit = limitOf(job);
    if (limit === undefined) return false;
    const q = job.queueing;
    const key =
      q?.mode === 'queue'
        ? q.key
        : q === undefined && job.action.type === 'continue'
          ? job.action.key
          : undefined;
    let slug: string | undefined;
    if (key !== undefined) {
      if (/\bgate\./.test(key)) return false;
      const rendered = keySlug(key, payload, undefined);
      if (rendered === null) return false;
      slug = rendered;
    }
    const scope = slug === undefined ? job.id : `${job.id}#${slug}`;
    const { queued, slots } = this.store.scope(scope);
    if (queued === 0 && slots < limit) return false;
    // A fire into the chat the job already holds a slot on opens no new one, so the limit does not stop it.
    if (job.action.type === 'continue') {
      const chatId = ensureChatId(job.id, slug, this.append.generation(job, slug));
      if (this.store.slots.take(chatId).some(([, i]) => i.jobId === job.id)) return false;
    }
    return true;
  }

  /**
   * The check let a fire through. It may have taken a minute, so the job is read again: one deleted,
   * switched off or edited meanwhile is not started, and says why. A fire that then throws is a failed
   * run, never a silent one.
   */
  private async afterCheck(
    job: Job,
    payload: unknown,
    trigger: RunTrigger,
    gated: GatePassed,
  ): Promise<void> {
    try {
      // No store, nothing to read it from.
      const stop = this.o.jobs ? whyNotAfterCheck(job, this.o.jobs.get(job.id), trigger) : null;
      if (stop !== null) {
        if ('deleted' in stop) {
          this.o.logger.warn(
            { jobId: job.id },
            'jobs: the job was deleted while its check was running, the fire did not start',
          );
        } else this.outcomes.gateSkipped(job, trigger, payload, stop.reason);
        return;
      }
      await this.fire(job, payload, trigger, gated);
    } catch (err) {
      this.outcomes.failed(
        job.id,
        trigger,
        `The check passed, but the run could not start: ${(err as Error).message}`,
        payload,
        job.action.type,
      );
    }
  }

  /** A fire past the job's budget is refused and the job switched off, so its triggers stop. */
  private switchOff(job: Job, payload: unknown, trigger: RunTrigger, why: string): DispatchResult {
    if (!this.o.jobs) throw new Error('the fire budget needs the dispatcher to be given `jobs`');
    // Fires already on their way in when the job went off land here too.
    if (this.o.jobs.get(job.id)?.enabled === true) this.o.jobs.disable(job.id);
    this.outcomes.failed(job.id, trigger, why, payload, job.action.type);
    return { status: 'rejected', id: this.newId() };
  }

  /**
   * Asks a check once for a person trying it, as a real fire would be asked. No run row, no action, and
   * no fire budget: nothing here is a fire.
   */
  testGate(asked: JobGateTestBody): Promise<JobGateTestResult> {
    return this.gate.test(asked, { payload: { firedAt: new Date(this.nowMs()).toISOString() } });
  }

  heldCount(jobId: string): number {
    return this.held.count(jobId);
  }

  releaseHeld(): Promise<{ released: number }> {
    return this.held.release();
  }

  /** An action's fire, once the roster has answered for the chats it may decide on. */
  private async fire(
    job: Job,
    payload: unknown,
    trigger: RunTrigger,
    gated?: GatePassed,
  ): Promise<DispatchResult> {
    const { action } = job;
    const slug =
      action.type === 'continue' && action.key !== undefined
        ? keySlug(action.key, payload, gated)
        : undefined;
    const seqs = await this.o.chatsReady?.(
      action.type === 'message'
        ? [action.chatId]
        : action.type === 'continue' && slug !== null
          ? this.append.chatsRead(job, slug, action.shareKey === true)
          : [],
    );
    const fireId = this.newId();
    const planned = planFire(this.plan, job, payload, trigger, gated, fireId);
    if ('refused' in planned) {
      this.outcomes.failed(job.id, trigger, planned.refused, payload, job.action.type);
      return { status: 'rejected', id: fireId };
    }
    const { fire } = planned;
    const hostId = fire.delivery.hostId;

    // A fire delivering into a chat this job already runs skips the gate: the limit bounds how many chats a
    // job has working at once, and this one opens no new chat. Queueing it would make the update wait for
    // the very run it is meant to correct.
    const intoOwnChat =
      fire.delivery.kind === 'chat' &&
      this.store.slots.take(fire.delivery.chatId).some(([, i]) => i.jobId === job.id);
    const scope = this.store.scope(scopeOf(fire));
    const next = nextState({
      limit: fire.limit,
      queued: scope.queued,
      inFlight: scope.slots,
      intoOwnChat,
      hostOnline: this.hostOnline(hostId),
    });
    if (next === 'queue') {
      this.store.add({ ...fire, state: 'queued' });
      this.queued(fire);
      return { status: 'queued', id: fireId };
    }
    // The run is written when the host answers, not now.
    if (next === 'send') {
      const event = this.launch(fire, {
        fresh: true,
        takeSlot: !intoOwnChat,
        nextSeq: fire.delivery.kind === 'chat' ? seqs?.get(fire.delivery.chatId) : undefined,
      });
      return event === null
        ? { status: 'queued', id: fireId }
        : { status: 'sent', id: fireId, event };
    }

    // The addressed host is offline: keep the fire against it and log it as pending.
    this.store.add({ ...fire, state: 'waiting_host' });
    this.dropOverflow(job.id);
    this.outcomes.waiting('buffered', fire);
    this.outage.settle(hostId);
    this.o.logger.warn(
      { jobId: job.id, fireId, hostId },
      'jobs: addressed host offline, buffered action',
    );
    return { status: 'buffered', id: fireId };
  }

  /** Past the cap the oldest waiting fire of the job goes: the stalest undelivered work is the least worth keeping. */
  private dropOverflow(jobId: string): void {
    const cap = this.o.pendingCapPerJob ?? PENDING_CAP_PER_JOB;
    while (this.store.waitingOfJob.size(jobId) > cap) {
      const f = this.store.get(this.store.waitingOfJob.take(jobId, 1)[0]?.[0] ?? '');
      if (!f || f.state === 'held' || !this.store.remove(f)) return;
      this.outcomes.dropped(f, cap);
      this.outage.settle(f.delivery.hostId);
    }
  }
}
