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
  ManagerFinishedChat,
  ManagerFinishedResultEvent,
  ManagerFinishedStatus,
  WireEvent,
} from '@patch/wire';
import { goalSetOpen, SPECIAL_THREAD_IDS, spokenClock } from '@patch/wire';
import type { ChatState } from './chat-state.js';
import { isSnoozedAt } from './roster.js';
import { accountZone, type AccountSettings } from './settings.js';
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

/**
 * How long the Manager is held to a finished chat it was told about: past
 * this, the user writing to that chat is no longer news to it.
 */
export const TOLD_KEPT_MS = 7 * 24 * 60 * 60_000;

/** What survives a server restart: the chats still to deliver, the batch window, the last delivery and the chats the Manager was told about. */
const StoredFile = z
  .object({
    version: z.literal(3),
    pending: z.array(z.string().min(1)),
    windowStartedAt: z.number().int().nonnegative().nullable(),
    lastSent: z
      .object({ at: z.number().int().nonnegative(), chats: z.number().int().positive() })
      .strict()
      .nullable(),
    /** Chat id → when the Manager was told it finished, until the user writes to it. */
    told: z.record(z.string().min(1), z.number().int().nonnegative()),
    /** Chat id → when the user wrote to a told chat, until the Manager is told that. */
    movedOn: z.record(z.string().min(1), z.number().int().nonnegative()),
  })
  .strict();

/** The second release's file: no record of what the Manager was told. */
const StoredFileV2 = z
  .object({
    version: z.literal(2),
    pending: z.array(z.string().min(1)),
    /** When the first chat joined an empty batch; null while nothing is waiting. */
    windowStartedAt: z.number().int().nonnegative().nullable(),
    lastSent: z
      .object({ at: z.number().int().nonnegative(), chats: z.number().int().positive() })
      .strict()
      .nullable(),
  })
  .strict();

/** The first release's file: its clock ran from the last delivery, and it kept no last delivery. */
const StoredFileV1 = z
  .object({
    version: z.literal(1),
    pending: z.array(z.string().min(1)),
    lastDeliveryAt: z.number().int().nonnegative(),
  })
  .strict();

/** What `patch threads send-finished` did. */
export type SendFinishedOutcome =
  | { outcome: 'nothing-waiting' }
  | { outcome: 'in-flight'; chats: number }
  | { outcome: 'sent'; chats: number }
  | { outcome: 'refused'; reason: string };

export interface ManagerFinishedDeps {
  chats: Pick<ChatState, 'open' | 'held'>;
  settings: () => AccountSettings;
  /** The Manager's home host when it is online, else undefined. */
  managerHostId: () => string | undefined;
  /**
   * Whether the host takes `manager.finished_run` (`host.host.managerFinished`);
   * undefined until it has described itself since connecting.
   */
  hostTakesFinished: (hostId: string) => boolean | undefined;
  /** The name the user gave a host, when it has one. */
  hostName?: (hostId: string) => string | undefined;
  /** Ask the home host to deliver (fire-and-forget; the result arrives via `onResult`). */
  deliver: (req: { runId: string; chats: ManagerFinishedChat[]; windowMinutes?: number }) => void;
  /**
   * Send the Manager a machine turn (a `chat.input` on its home host): it
   * shows in the thread and wakes the Manager. Throws when it cannot be sent.
   */
  tellManager: (req: { message: string; localId: string }) => void;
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
  /** Whether each chat's goals were open as last seen, so one ending on an idle chat is noticed. */
  private readonly lastGoalOpen = new Map<string, boolean>();
  /** When the first chat joined an empty batch; the batched interval runs from here. */
  private windowStartedAt: number | null = null;
  private lastSent: { at: number; chats: number } | null = null;
  /** The home host that has been reported as too old, so it is said once. */
  private outdatedReported: string | undefined;
  /** The delivery whose result has not come back — one at a time — and its chats. */
  private inFlight: { runId: string; since: number; chats: string[] } | undefined;
  /** Set after a failed delivery: its chats are sent again once this passes. */
  private retryAfter: number | undefined;
  /** Whether the user has been told about the current run of failures. */
  private failureReported = false;
  /** Chats the Manager was told finished, and when: the user writing to one after that makes it out of date. */
  private told = new Map<string, number>();
  /** Told chats the user has written to since, and when, waiting to be sent to the Manager. */
  private movedOn = new Map<string, number>();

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
      const json: unknown = JSON.parse(text);
      const v1 = StoredFileV1.safeParse(json);
      if (v1.success) {
        this.pending = new Set(v1.data.pending);
        if (this.pending.size > 0) this.windowStartedAt = v1.data.lastDeliveryAt;
        return;
      }
      const v2 = StoredFileV2.safeParse(json);
      const stored = v2.success ? { ...v2.data, told: {}, movedOn: {} } : StoredFile.parse(json);
      this.pending = new Set(stored.pending);
      this.windowStartedAt = this.pending.size > 0 ? stored.windowStartedAt : null;
      this.lastSent = stored.lastSent;
      this.told = new Map(Object.entries(stored.told));
      this.movedOn = new Map(Object.entries(stored.movedOn));
    } catch (err) {
      // Re-derivable: losing it costs one batch of finished chats, never the
      // server. Loud, so a broken file is seen.
      this.deps.logger.error(
        { path, err: (err as Error).message },
        'manager-finished: pending chats file is unreadable, starting empty',
      );
    }
  }

  /** Written atomically (temp file + rename); a chat in flight is kept until it is confirmed. */
  private save(): void {
    const { path } = this.deps;
    if (path === undefined) return;
    const pending = [...new Set([...(this.inFlight?.chats ?? []), ...this.pending])];
    const body: z.infer<typeof StoredFile> = {
      version: 3,
      pending,
      windowStartedAt: this.windowStartedAt,
      lastSent: this.lastSent,
      told: Object.fromEntries(this.told),
      movedOn: Object.fromEntries(this.movedOn),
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

  /** Off: the setting is off, or the Manager is disabled. */
  private isOff(): boolean {
    return (
      this.deps.settings().managerWake === 'off' ||
      this.deps.chats.held(SPECIAL_THREAD_IDS.manager)?.disabled === true
    );
  }

  private clearPending(): void {
    this.retryAfter = undefined;
    this.failureReported = false;
    if (this.pending.size === 0 && this.told.size === 0 && this.movedOn.size === 0) return;
    this.told.clear();
    this.movedOn.clear();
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

  /** The Manager thread's row and the chats waiting are opened, so what is read of them next is read from their rows. */
  private async openChats(extra: readonly string[] = []): Promise<void> {
    const ids = [SPECIAL_THREAD_IDS.manager, ...this.pending, ...extra];
    await Promise.all(ids.map((id) => this.deps.chats.open(id)));
  }

  async observe(event: WireEvent): Promise<void> {
    if (event.type !== 'chat.state') return;
    await this.openChats([event.chatId]);
    this.observeState(event);
  }

  private observeState(event: ChatStateEvent): void {
    const chatId = event.chatId;
    const previous = this.lastActivity.get(chatId);
    const phase = turnPhase(event.chatStatus);
    if (phase !== undefined) this.lastActivity.set(chatId, phase);
    const wasGoalOpen = this.lastGoalOpen.get(chatId);
    if (event.goalSet !== undefined) this.lastGoalOpen.set(chatId, goalSetOpen(event.goalSet));
    if (SPECIAL_IDS.has(chatId)) return;
    this.noticeMovedOn(event);
    // It started working again before the delivery went: it has not finished.
    if (phase === 'running') {
      this.removePending(chatId);
      return;
    }
    // Off means nothing is collected, so no backlog floods in when it is turned on.
    if (this.isOff()) return;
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
    if (this.deps.settings().managerWake === 'each') this.attempt();
  }

  /**
   * The user wrote to a chat after the Manager was told it finished: what the
   * Manager holds about it is out of date, so it is told that, on the next tick.
   */
  private noticeMovedOn(event: ChatStateEvent): void {
    const chatId = event.chatId;
    const toldAt = this.told.get(chatId);
    if (toldAt === undefined) return;
    // Only as the host says it: the registry falls back to `lastUpdated` for a host without it.
    const wrote = event.lastUserActivity;
    if (wrote === undefined || wrote <= toldAt) return;
    this.told.delete(chatId);
    this.movedOn.set(chatId, wrote);
    this.save();
  }

  /** The Manager is told which chats the user has written to since it was told they finished; kept until it can be. */
  private async sendMovedOn(): Promise<void> {
    if (this.movedOn.size === 0) return;
    if (this.deps.managerHostId() === undefined) return;
    let zone: string;
    try {
      zone = accountZone(this.deps.settings());
    } catch (err) {
      this.deps.logger.error(
        { err: (err as Error).message },
        'manager-finished: cannot say when chats moved on, kept until the time zone is set',
      );
      return;
    }
    const now = this.now();
    const rows = await Promise.all(
      [...this.movedOn].map(([chatId]) => this.deps.chats.open(chatId)),
    );
    const lines = [...this.movedOn].flatMap(([chatId, wrote], i) => {
      const chat = rows[i];
      if (!chat) return [];
      const name = (chat.name ?? basename(chat.folder)).replace(/\n/g, ' ');
      return [
        `Moved on · "${name}": the user wrote to it at ${spokenClock(wrote, now, zone)}, after you were told it finished. Its last reply you were given is out of date. (chat ${chatId})`,
      ];
    });
    const chats = this.movedOn.size;
    if (lines.length === 0) {
      this.movedOn.clear();
      this.save();
      return;
    }
    try {
      this.deps.tellManager({ message: lines.join('\n'), localId: this.idGenerator() });
    } catch (err) {
      this.deps.logger.error(
        { err: (err as Error).message },
        'manager-finished: could not tell the Manager chats moved on, kept for the next tick',
      );
      return;
    }
    this.movedOn.clear();
    this.save();
    this.deps.logger.info({ chats }, 'manager-finished: told the Manager chats moved on');
  }

  /** Told chats that are gone, or were told long ago, are no longer watched. */
  private async pruneTold(): Promise<void> {
    const cutoff = this.now() - TOLD_KEPT_MS;
    let changed = false;
    for (const [chatId, at] of [...this.told]) {
      if (at < cutoff || (await this.deps.chats.open(chatId)) === undefined) {
        this.told.delete(chatId);
        changed = true;
      }
    }
    if (changed) this.save();
  }

  /**
   * Whether a chat is one the Manager is told about: active, idle, not
   * snoozed, not hidden, no goal in progress, not a special thread. Checked
   * when it finishes and again when the delivery goes.
   */
  private eligible(chatId: string): boolean {
    if (SPECIAL_IDS.has(chatId)) return false;
    const chat = this.deps.chats.held(chatId);
    if (!chat) return false;
    if (chat.status !== 'active') return false;
    // As the host last said: the registry's own activity is the server's verdict.
    const activity = this.lastActivity.get(chatId);
    if (activity === 'running' || activity === 'permission') return false;
    if (isSnoozedAt(chat, this.now())) return false;
    if (chat.hidden) return false;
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

  private attempt(force = false): SendFinishedOutcome {
    if (this.isOff()) {
      this.clearPending();
      return {
        outcome: 'refused',
        reason:
          this.deps.settings().managerWake === 'off'
            ? 'finished chats are off'
            : 'the Manager is disabled',
      };
    }
    if (this.inFlight !== undefined) {
      if (this.now() - this.inFlight.since < IN_FLIGHT_STALE_MS) {
        return { outcome: 'in-flight', chats: this.inFlight.chats.length };
      }
      this.deps.logger.warn(
        { runId: this.inFlight.runId },
        'manager-finished: delivery never reported back, no longer waiting for it',
      );
      this.failed('the Manager’s home host did not answer', false);
    }
    if (this.pending.size === 0) return { outcome: 'nothing-waiting' };
    if (!force && this.retryAfter !== undefined && this.now() < this.retryAfter) {
      return { outcome: 'refused', reason: 'a delivery failed; retrying shortly' };
    }
    const held = this.heldBy();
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
    this.inFlight = { runId, since: this.now(), chats: chats.map((c) => c.chatId) };
    this.save();
    const batched = settings.managerWake === 'batched' && !force;
    try {
      this.deps.deliver({
        runId,
        chats,
        ...(batched ? { windowMinutes: settings.managerWakeIntervalMinutes } : {}),
      });
    } catch (err) {
      this.deps.logger.error(
        { runId, err: (err as Error).message },
        'manager-finished: delivery could not be sent',
      );
      this.failed((err as Error).message, false);
      return { outcome: 'refused', reason: (err as Error).message };
    }
    this.deps.logger.info({ runId, chats: chats.length }, 'manager-finished: delivery requested');
    return { outcome: 'sent', chats: chats.length };
  }

  /**
   * Why a delivery cannot go to the home host now, if it cannot: offline, not
   * yet described, or too old to take `manager.finished_run`. A host too old
   * is told to the user once, until it is updated or the home moves.
   */
  private heldBy(report = true): { reason: string } | undefined {
    const hostId = this.deps.managerHostId();
    if (!hostId) return { reason: 'the Manager’s home host is offline' };
    const takes = this.deps.hostTakesFinished(hostId);
    if (takes === undefined) return { reason: 'the Manager’s home host is still connecting' };
    if (takes) {
      if (report) this.outdatedReported = undefined;
      return undefined;
    }
    const message = `Manager host ${this.deps.hostName?.(hostId) ?? hostId} needs updating for finished chats`;
    if (report && this.outdatedReported !== hostId) {
      this.outdatedReported = hostId;
      this.deps.logger.warn({ hostId }, 'manager-finished: home host too old, chats kept');
      this.deps.reportFailure?.(message);
    }
    return { reason: message };
  }

  /**
   * A delivery did not land: its chats go back at the front of the queue and
   * are tried again after a pause. The user is told once per run of failures —
   * by the Manager's own thread when the home host wrote it there (`recorded`),
   * otherwise by a notification.
   */
  private failed(reason: string, recorded: boolean): void {
    const chats = this.inFlight?.chats ?? [];
    this.inFlight = undefined;
    // A disabled Manager is sent nothing and nothing is kept.
    if (this.isOff()) {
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
    if (this.isOff()) {
      this.clearPending();
      return false;
    }
    await this.pruneTold();
    await this.sendMovedOn();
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
    return this.attempt().outcome === 'sent';
  }

  /** Deliver what has finished so far, now (`patch threads send-finished`). */
  async sendNow(): Promise<SendFinishedOutcome> {
    await this.openChats();
    return this.attempt(true);
  }

  /** What is waiting and when the last delivery went (Settings → Manager, `patch threads finished`). */
  async status(): Promise<ManagerFinishedStatus> {
    await this.openChats();
    const waiting = this.pending.size;
    const held = waiting > 0 && !this.isOff() ? this.heldBy(false) : undefined;
    return {
      waiting,
      sending: this.inFlight?.chats.length ?? 0,
      lastSent: this.lastSent,
      ...(held ? { held: held.reason } : {}),
    };
  }

  async onResult(
    event: Pick<ManagerFinishedResultEvent, 'runId' | 'delivered' | 'error' | 'recorded'>,
  ): Promise<void> {
    await this.openChats();
    this.applyResult(event);
  }

  private applyResult(
    event: Pick<ManagerFinishedResultEvent, 'runId' | 'delivered' | 'error' | 'recorded'>,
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
      this.failed(event.error, event.recorded === true);
      return;
    }
    if (event.delivered > 0) {
      this.lastSent = { at: this.now(), chats: event.delivered };
      for (const chatId of this.inFlight.chats) {
        this.told.set(chatId, this.now());
        this.movedOn.delete(chatId);
      }
    }
    this.inFlight = undefined;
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
