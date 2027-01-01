// Finished chats → the Manager (spec/06 § Finished chats).
//
// The server sees every host's chats, so it is the one that notices a chat
// finishing. It decides only which chats count and when a delivery is due
// (`managerWake`); the turn itself — reading each chat's last reply and
// sending one message into the Manager — is the Manager's home host's
// (`SpecialThread.deliverFinished`).

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { Logger } from 'pino';
import { z } from 'zod';
import type {
  ChatStateEvent,
  ChatSummary,
  ManagerFinishedChat,
  ManagerFinishedResultEvent,
  ManagerFinishedStatus,
  WireEvent,
} from '@patch/wire';
import { goalSetOpen, SPECIAL_THREAD_IDS } from '@patch/wire';
import type { ChatState } from './chat-state.js';
import { isSnoozedAt } from './roster.js';
import type { AccountSettings } from './settings.js';
import { turnPhase, type TurnPhase } from './chat-status.js';

/**
 * How long a delivery may go without its result before the collector stops
 * waiting for it (the host restarted mid-delivery). Reading a few chats'
 * history across hosts takes seconds; this is far past that.
 */
export const IN_FLIGHT_STALE_MS = 10 * 60_000;

/** After a delivery fails, how long its chats wait before they are sent again. */
export const RETRY_AFTER_FAILURE_MS = 5 * 60_000;

const SPECIAL_IDS: ReadonlySet<string> = new Set(Object.values(SPECIAL_THREAD_IDS));

/** What a chat had to say when it was sent to the Manager: its latest reply, and the requests it had open. */
const Said = z
  .object({ replySeq: z.number().int().min(-1), requests: z.array(z.string().min(1)) })
  .strict();
type Said = z.infer<typeof Said>;

/** A delivery the home host has not confirmed, with what each of its chats had to say. */
const InFlight = z
  .object({
    runId: z.string().min(1),
    since: z.number().int().nonnegative(),
    chats: z.record(z.string().min(1), Said),
  })
  .strict();

/** What survives a server restart. */
const StoredFile = z
  .object({
    version: z.literal(4),
    pending: z.array(z.string().min(1)),
    /** This and `reported` are absent from a file written before they were kept. */
    inFlight: InFlight.nullable().default(null),
    reported: z.record(z.string().min(1), Said).default({}),
    windowStartedAt: z.number().int().nonnegative().nullable(),
    lastSent: z
      .object({ at: z.number().int().nonnegative(), chats: z.number().int().positive() })
      .strict()
      .nullable(),
  })
  .strict();

/** What `patch threads send-finished` did. */
export type SendFinishedOutcome =
  | { outcome: 'nothing-waiting' }
  | { outcome: 'in-flight'; chats: number }
  | { outcome: 'sent'; chats: number }
  | { outcome: 'refused'; reason: string };

export interface ManagerFinishedDeps {
  chats: Pick<ChatState, 'open' | 'held' | 'factsOf'>;
  /** An app tells the person about this chat itself (spec/01 § App items). */
  isQuiet?: (chatId: string) => boolean;
  settings: () => AccountSettings;
  /** Whether a host's link is up. */
  hostOnline: (hostId: string) => boolean;
  /** Whether the host has described itself since connecting. */
  hostDescribed: (hostId: string) => boolean;
  /** The name the user gave a host, when it has one. */
  hostName?: (hostId: string) => string | undefined;
  /** Ask the home host to deliver (fire-and-forget; the result arrives via `onResult`). */
  deliver: (
    hostId: string,
    req: { runId: string; chats: ManagerFinishedChat[]; windowMinutes?: number },
  ) => void;
  /**
   * Tell the user a delivery failed where the Manager's thread could not say
   * so itself (the home host never answered, or answered without writing it).
   */
  reportFailure?: (message: string) => void;
  /** Where the pending chats, batch window and last delivery are kept; memory only when absent. */
  path?: string;
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  now?: () => number;
  idGenerator?: () => string;
}

export class ManagerFinishedCollector {
  private readonly deps: ManagerFinishedDeps;
  private readonly now: () => number;
  private readonly idGenerator: () => string;
  /** Chats that finished since the last delivery, in the order they finished. */
  private pending = new Set<string>();
  private readonly lastActivity = new Map<string, TurnPhase>();
  /** Chats whose last status was waiting on the user (a question or a permission). */
  private readonly waitingOnUser = new Set<string>();
  /** Whether each chat's goals were open as last seen, so one ending on an idle chat is noticed. */
  private readonly lastGoalOpen = new Map<string, boolean>();
  /** When the first chat joined an empty batch; the batched interval runs from here. */
  private windowStartedAt: number | null = null;
  private lastSent: { at: number; chats: number } | null = null;
  /** The delivery whose result has not come back — one at a time — and its chats. */
  private inFlight: z.infer<typeof InFlight> | null = null;
  /** What each chat had to say when the Manager was last told about it. */
  private reported = new Map<string, Said>();
  /** Set after a failed delivery: its chats are sent again once this passes. */
  private retryAfter: number | undefined;
  /** Whether the user has been told about the current run of failures. */
  private failureReported = false;

  constructor(deps: ManagerFinishedDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
    this.idGenerator =
      deps.idGenerator ?? (() => `finished-${this.now()}-${Math.random().toString(36).slice(2)}`);
    this.load();
  }

  private load(): void {
    const { path } = this.deps;
    if (path === undefined) return;
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      this.deps.logger.error(
        { path, err: (err as Error).message },
        'manager-finished: could not read the pending chats, starting empty',
      );
      return;
    }
    try {
      const stored = StoredFile.parse(JSON.parse(text));
      this.pending = new Set(stored.pending);
      this.inFlight = stored.inFlight;
      this.reported = new Map(Object.entries(stored.reported));
      this.windowStartedAt = this.pending.size > 0 ? stored.windowStartedAt : null;
      this.lastSent = stored.lastSent;
    } catch (err) {
      // Re-derivable: losing it costs one batch of finished chats, never the
      // server. Loud, so a broken file is seen.
      this.deps.logger.error(
        { path, err: (err as Error).message },
        'manager-finished: pending chats file is unreadable, starting empty',
      );
    }
  }

  /** Written atomically (temp file + rename). */
  private save(): void {
    const { path } = this.deps;
    if (path === undefined) return;
    const body: z.infer<typeof StoredFile> = {
      version: 4,
      pending: [...this.pending],
      inFlight: this.inFlight,
      reported: Object.fromEntries(this.reported),
      windowStartedAt: this.windowStartedAt,
      lastSent: this.lastSent,
    };
    try {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, path);
    } catch (err) {
      this.deps.logger.error(
        { path, err: (err as Error).message },
        'manager-finished: could not write the pending chats',
      );
    }
  }

  /** The Manager's home host, when its link is up. */
  private onlineHost(home: ChatSummary | undefined): string | undefined {
    return home && this.deps.hostOnline(home.hostId) ? home.hostId : undefined;
  }

  /** Off: the setting is off, or the Manager is disabled. */
  private isOff(home: ChatSummary | undefined): boolean {
    return this.deps.settings().managerWake === 'off' || home?.disabled === true;
  }

  private clearPending(): void {
    this.retryAfter = undefined;
    this.failureReported = false;
    if (this.pending.size === 0) return;
    this.pending.clear();
    this.windowStartedAt = null;
    this.save();
  }

  /** The batch window opens when the first chat joins an empty batch, not at the last delivery. */
  private addPending(chatId: string): void {
    if (this.pending.has(chatId)) return;
    if (this.pending.size === 0) this.windowStartedAt = this.now();
    this.pending.add(chatId);
    this.save();
  }

  private removePending(chatId: string): void {
    if (!this.pending.delete(chatId)) return;
    if (this.pending.size === 0) this.windowStartedAt = null;
    this.save();
  }

  /** The waiting chats are opened, so what is read of them next is read from their rows. */
  private async openChats(extra: readonly string[] = []): Promise<void> {
    await Promise.all([...this.pending, ...extra].map((id) => this.deps.chats.open(id)));
  }

  /** The Manager's row, which names the host it lives on, wherever that row is kept. */
  private home(): Promise<ChatSummary | undefined> {
    return this.deps.chats.open(SPECIAL_THREAD_IDS.manager);
  }

  async observe(event: WireEvent): Promise<void> {
    if (event.type !== 'chat.state') return;
    await this.openChats([event.chatId]);
    this.observeState(event, await this.home());
  }

  private observeState(event: ChatStateEvent, home: ChatSummary | undefined): void {
    const chatId = event.chatId;
    const previous = this.lastActivity.get(chatId);
    const phase = turnPhase(event.chatStatus);
    if (phase !== undefined) this.lastActivity.set(chatId, phase);
    const wasWaiting = this.waitingOnUser.has(chatId);
    // A host that is away says nothing new about what the chat is waiting on.
    if (event.chatStatus !== undefined && phase !== 'away') {
      if (event.chatStatus.state === 'waiting_for_user') this.waitingOnUser.add(chatId);
      else this.waitingOnUser.delete(chatId);
    }
    const wasGoalOpen = this.lastGoalOpen.get(chatId);
    if (event.goalSet !== undefined) this.lastGoalOpen.set(chatId, goalSetOpen(event.goalSet));
    if (SPECIAL_IDS.has(chatId)) return;
    if (event.status === 'deleted' && this.reported.delete(chatId)) this.save();
    // Started waiting on the user: the Manager fields it, goal or not.
    // The first sighting since a restart is not a change, so is not said again.
    if (previous !== undefined && !wasWaiting && this.waitingOnUser.has(chatId)) {
      if (this.isOff(home) || !this.eligible(chatId)) return;
      this.addPending(chatId);
      if (this.deps.settings().managerWake === 'each') this.attempt(home);
      return;
    }
    // It started working again before the delivery went: it has not finished.
    if (phase === 'running') {
      this.removePending(chatId);
      return;
    }
    // Off means nothing is collected, so no backlog floods in when it is turned on.
    if (this.isOff(home)) return;
    const wentIdle = phase === 'idle' && previous === 'running' && event.stoppedBy === undefined;
    // Goals met, given up or cleared end the chat's work as surely as a turn
    // does, in a later frame with the chat already idle.
    const goalEnded =
      wasGoalOpen === true &&
      event.goalSet !== undefined &&
      !goalSetOpen(event.goalSet) &&
      this.lastActivity.get(chatId) === 'idle';
    if (!wentIdle && !goalEnded) return;
    if (!this.eligible(chatId)) return;
    this.addPending(chatId);
    if (this.deps.settings().managerWake === 'each') this.attempt(home);
  }

  private saying(chatId: string): Said {
    return {
      replySeq: this.deps.chats.held(chatId)?.lastMessageSeq ?? -1,
      requests: this.deps.chats.factsOf(chatId).host.requests.map((r) => r.id),
    };
  }

  /** Whether the chat has a reply or a request the Manager has not been told about. */
  private hasNews(chatId: string): boolean {
    const told = this.reported.get(chatId);
    if (told === undefined) return true;
    const { replySeq, requests } = this.saying(chatId);
    return replySeq > told.replySeq || requests.some((id) => !told.requests.includes(id));
  }

  /**
   * Whether a chat is one the Manager is told about: with something new to say, active, not snoozed, not
   * hidden, not kept quiet by an app, not a special thread, and either waiting on the user or idle with
   * no goal in progress. Checked when it finishes and again when the delivery goes.
   */
  private eligible(chatId: string): boolean {
    if (SPECIAL_IDS.has(chatId)) return false;
    const chat = this.deps.chats.held(chatId);
    if (!chat) return false;
    if (chat.status !== 'active') return false;
    if (isSnoozedAt(chat, this.now())) return false;
    if (chat.hidden) return false;
    if (this.deps.isQuiet?.(chatId)) return false;
    if (!this.hasNews(chatId)) return false;
    // Waiting on the user: the Manager fields it, whatever its turn or goal.
    if (this.waitingOnUser.has(chatId)) return true;
    // As the host last said: the registry's own activity is the server's verdict.
    const activity = this.lastActivity.get(chatId);
    if (activity === 'running' || activity === 'permission') return false;
    // A goal keeps the chat working on its own; it is not finished yet.
    if (goalSetOpen(chat.goalSet)) return false;
    return true;
  }

  private toChat(chatId: string): ManagerFinishedChat | undefined {
    if (!this.eligible(chatId)) return undefined;
    const chat = this.deps.chats.held(chatId)!;
    const hostName = this.deps.hostName?.(chat.hostId);
    return {
      chatId,
      hostId: chat.hostId,
      ...(hostName ? { hostName } : {}),
      folder: chat.folder,
      name: chat.name ?? basename(chat.folder),
    };
  }

  private attempt(home: ChatSummary | undefined, force = false): SendFinishedOutcome {
    if (this.isOff(home)) {
      this.clearPending();
      return {
        outcome: 'refused',
        reason:
          this.deps.settings().managerWake === 'off'
            ? 'finished chats are off'
            : 'the Manager is disabled',
      };
    }
    if (this.inFlight !== null) {
      if (this.now() - this.inFlight.since < IN_FLIGHT_STALE_MS) {
        return { outcome: 'in-flight', chats: Object.keys(this.inFlight.chats).length };
      }
      this.deps.logger.warn(
        { runId: this.inFlight.runId },
        'manager-finished: delivery never reported back, no longer waiting for it',
      );
      this.failed(home, 'the Manager’s home host did not answer', false);
    }
    if (this.pending.size === 0) return { outcome: 'nothing-waiting' };
    if (!force && this.retryAfter !== undefined && this.now() < this.retryAfter) {
      return { outcome: 'refused', reason: 'a delivery failed; retrying shortly' };
    }
    const hostId = this.onlineHost(home);
    const held = this.heldBy(hostId);
    // Kept for when the home host is back, or updated.
    if (held !== undefined) return { outcome: 'refused', reason: held.reason };
    const settings = this.deps.settings();
    const chats = [...this.pending]
      .map((id) => this.toChat(id))
      .filter((c): c is ManagerFinishedChat => c !== undefined);
    this.pending.clear();
    this.windowStartedAt = null;
    if (chats.length === 0) {
      this.save();
      return { outcome: 'nothing-waiting' };
    }
    const runId = this.idGenerator();
    this.inFlight = {
      runId,
      since: this.now(),
      chats: Object.fromEntries(chats.map((c) => [c.chatId, this.saying(c.chatId)])),
    };
    this.save();
    const batched = settings.managerWake === 'batched' && !force;
    try {
      this.deps.deliver(hostId!, {
        runId,
        chats,
        ...(batched ? { windowMinutes: settings.managerWakeIntervalMinutes } : {}),
      });
    } catch (err) {
      this.deps.logger.error(
        { runId, err: (err as Error).message },
        'manager-finished: delivery could not be sent',
      );
      this.failed(home, (err as Error).message, false);
      return { outcome: 'refused', reason: (err as Error).message };
    }
    this.deps.logger.info({ runId, chats: chats.length }, 'manager-finished: delivery requested');
    return { outcome: 'sent', chats: chats.length };
  }

  /**
   * Why a delivery cannot go to the home host now, if it cannot: offline or
   * not yet described.
   */
  private heldBy(hostId: string | undefined): { reason: string } | undefined {
    if (!hostId) return { reason: 'the Manager’s home host is offline' };
    if (!this.deps.hostDescribed(hostId)) {
      return { reason: 'the Manager’s home host is still connecting' };
    }
    return undefined;
  }

  /**
   * A delivery did not land: its chats go back at the front of the queue and
   * are tried again after a pause. The user is told once per run of failures —
   * by the Manager's own thread when the home host wrote it there (`recorded`),
   * otherwise by a notification.
   */
  private failed(home: ChatSummary | undefined, reason: string, recorded: boolean): void {
    const chats = Object.keys(this.inFlight?.chats ?? {});
    this.inFlight = null;
    // A disabled Manager is sent nothing and nothing is kept.
    if (this.isOff(home)) {
      this.clearPending();
      return;
    }
    this.pending = new Set([...chats, ...this.pending]);
    if (this.pending.size > 0) this.windowStartedAt ??= this.now();
    this.retryAfter = this.now() + RETRY_AFTER_FAILURE_MS;
    this.save();
    if (this.failureReported) return;
    this.failureReported = true;
    if (!recorded) {
      this.deps.reportFailure?.(
        `Finished chats were not delivered to the Manager: ${reason}. Patch will try again.`,
      );
    }
  }

  /**
   * A steady tick. Batched: delivers once the interval has passed and
   * something finished. Each one: retries chats held back by a delivery in
   * flight, a failed one or an offline home host.
   */
  async tick(): Promise<boolean> {
    await this.openChats();
    const home = await this.home();
    if (this.isOff(home)) {
      this.clearPending();
      return false;
    }
    const settings = this.deps.settings();
    // A failed delivery's chats go again when the pause is over, not at the next interval.
    if (
      settings.managerWake === 'batched' &&
      this.retryAfter === undefined &&
      this.windowStartedAt !== null &&
      this.now() - this.windowStartedAt < settings.managerWakeIntervalMinutes * 60_000
    ) {
      return false;
    }
    return this.attempt(home).outcome === 'sent';
  }

  /** Deliver what has finished so far, now (`patch threads send-finished`). */
  async sendNow(): Promise<SendFinishedOutcome> {
    await this.openChats();
    return this.attempt(await this.home(), true);
  }

  /** What is waiting and when the last delivery went (Settings → Manager, `patch threads finished`). */
  async status(): Promise<ManagerFinishedStatus> {
    await this.openChats();
    const home = await this.home();
    const waiting = this.pending.size;
    const held = waiting > 0 && !this.isOff(home) ? this.heldBy(this.onlineHost(home)) : undefined;
    return {
      waiting,
      sending: Object.keys(this.inFlight?.chats ?? {}).length,
      lastSent: this.lastSent,
      ...(held ? { held: held.reason } : {}),
    };
  }

  async onResult(
    event: Pick<ManagerFinishedResultEvent, 'runId' | 'delivered' | 'error' | 'recorded'>,
  ): Promise<void> {
    await this.openChats();
    this.applyResult(event, await this.home());
  }

  private applyResult(
    event: Pick<ManagerFinishedResultEvent, 'runId' | 'delivered' | 'error' | 'recorded'>,
    home: ChatSummary | undefined,
  ): void {
    if (this.inFlight?.runId !== event.runId) {
      this.deps.logger.warn(
        { runId: event.runId },
        'manager-finished: a result for a delivery no longer waited on',
      );
      return;
    }
    if (event.error !== undefined) {
      this.deps.logger.warn(
        { runId: event.runId, error: event.error },
        'manager-finished: delivery failed',
      );
      this.failed(home, event.error, event.recorded === true);
      return;
    }
    if (event.delivered > 0) {
      for (const [chatId, said] of Object.entries(this.inFlight.chats)) {
        this.reported.set(chatId, said);
      }
      this.lastSent = { at: this.now(), chats: event.delivered };
    }
    this.inFlight = null;
    this.retryAfter = undefined;
    this.failureReported = false;
    this.save();
    this.deps.logger.info(
      { runId: event.runId, delivered: event.delivered },
      'manager-finished: delivered',
    );
  }

  /** Test/diagnostics: the chats waiting for the next delivery. */
  pendingChats(): string[] {
    return [...this.pending];
  }
}
