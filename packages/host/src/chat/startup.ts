import { makePreviewSnippet } from './prompt.js';
import { listTurnDirs, type DurableTurnConfig } from '../durableTurn.js';
import { existsSync } from 'node:fs';
import { ChatMeta } from '../meta.js';
import { type ChatState } from '../chatState.js';
import type { ChatHostCore } from './hostCore.js';
import { ChatSnooze } from './snooze.js';
import { GoalRunner } from './goalRunner.js';
import { KeyedTimers } from './keyedTimers.js';
import { WakeScheduler } from '../wake.js';
import { LiveChats, metaHasLiveWork } from '../liveChats.js';
import { resumeAfterRestart, type RestartResumeHost } from '../restartResume.js';
import { OwedTurns } from '../owedTurn.js';
import { HostFacts } from './hostFacts.js';
import { WatchScheduler } from '../watch.js';
import { ChatPermissionMode } from '../permissionMode.js';
import type { TurnRun } from './turnRun.js';
import { TurnRefusals } from './refusals.js';
import { ChatLog } from '../chatLog.js';
import { recordEntries } from '../recordEntries.js';
import { TurnControl } from '../turnControl.js';
import type { HostOptions } from '../hostOptions.js';

/** How many records at the end of a chat's log are re-offered to the server at start. */
const LOG_TAIL_RESENT = 6;

export interface StartupHost extends ChatHostCore {
  readonly hostId: string;
  readonly chatLog: ChatLog;
  readonly liveChats: LiveChats;
  readonly durableTurns: DurableTurnConfig | undefined;
  readonly recordOnly: HostOptions['recordOnly'];
  readonly owed: OwedTurns;
  readonly pending: { hasScheduledWork(chatId: string): boolean };
  readonly turnControl: TurnControl<TurnRun>;
  readonly pumping: ReadonlySet<string>;
  readonly runs: ReadonlyMap<string, unknown>;
  readonly permissionMode: Pick<ChatPermissionMode, 'default'>;
  readonly snooze: Pick<ChatSnooze, 'rearm'>;
  readonly wake: Pick<WakeScheduler, 'loadAll'>;
  readonly watch: Pick<WatchScheduler, 'loadAll'>;
  readonly goals: Pick<GoalRunner, 'resumeDeferred'>;
  readonly hostFacts: Pick<HostFacts, 'emit'>;
  readonly refusals: Pick<TurnRefusals, 'fail'>;
  readHistory(req: { chatId: string; fromSeq: number; limit: number }): {
    events: Array<{ type: string }>;
  };
}

/** Bringing chats in from disk at start, on demand, and what they owed when the last host stopped. */
export class Startup {
  constructor(private readonly host: StartupHost) {}

  private readonly sweeps = new KeyedTimers<'liveTrim'>();

  stop(): void {
    this.sweeps.dispose();
  }

  /** Chats restored from disk: their next query is a resume and must carry a `sessionId` (spec/04, F1). Chats created live this process are not in it, so their first query starts a session. */
  readonly hydratedFromDisk = new Set<string>();
  /** Chats whose previous host left a turn (a runner on disk, or an owed one) while start-up waits for `host.reconciled`: input to them queues behind the turn about to be reattached, because starting one retires a surviving runner. */
  readonly awaitingRecovery = new Set<string>();
  private deferredStartupWork: ChatMeta[] | undefined;
  /** Chats being opened right now, so opening one that names itself does not recurse. */
  private readonly opening = new Set<string>();
  private restartHost: RestartResumeHost | undefined;

  /** The chat's state, loaded from disk when not in memory; it then resumes its session on the next query. */
  ensureLoaded(chatId: string): ChatState | undefined {
    const loaded = this.host.chatState.get(chatId);
    if (loaded) return loaded;
    const meta = this.host.metaStore.read(chatId);
    if (!meta) return undefined;
    this.host.chatState.hydrate([meta]);
    this.hydratedFromDisk.add(chatId);
    this.stampMissingPermissionMode(chatId);
    return this.host.chatState.get(chatId);
  }

  /** A chat persisted before chats carried a permission mode adopts the host default once, written to its meta (spec/02 § Permission mode). */
  private stampMissingPermissionMode(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    if (!state || state.permissionMode !== undefined) return;
    const mode = this.host.permissionMode.default();
    state.permissionMode = mode;
    this.host.metaStore.update(chatId, (m) => ({ ...m, permissionMode: mode }));
    this.host.logger.info(
      { chatId, permissionMode: mode },
      'chat had no permission mode; adopted the host default once',
    );
  }

  /** Record whether the chat's folder still exists (spec/04 § Resume). Archived and deleted chats are only flagged; any other is marked errored `folder_missing`. */
  private reconcileFolder(m: ChatMeta): ChatMeta {
    const missing = !existsSync(m.folder);
    if (!missing) {
      if (!m.folderMissing) return m;
      return this.host.metaStore.update(m.chatId, (x) => {
        const { folderMissing: _drop, ...rest } = x;
        return rest;
      });
    }
    if (m.status === 'archived' || m.status === 'deleted') {
      if (m.folderMissing) return m;
      return this.host.metaStore.update(m.chatId, (x) => ({ ...x, folderMissing: true }));
    }
    this.host.logger.warn(
      { chatId: m.chatId, folder: m.folder },
      'hydrate: folder no longer exists; chat marked errored (folder_missing)',
    );
    const message = `chat folder no longer exists: ${m.folder}`;
    return this.host.metaStore.update(m.chatId, (x) => ({
      ...x,
      folderMissing: true,
      status: 'errored',
      lastError:
        x.status === 'errored' && x.lastError
          ? x.lastError
          : { code: 'folder_missing', message, at: this.host.now() },
    }));
  }

  /** Load the chats with live or owed work (spec/02 § Chat loading) from the live list, or build the list with one full scan; every other chat opens when something names it. */
  hydrate(options: { deferWorkUntilReconciled?: boolean } = {}): void {
    const started = Date.now();
    const metas = this.metasToLoadAtStart();
    this.loadChats(metas);
    this.host.logger.info(
      { count: metas.length, tookMs: Date.now() - started },
      'chat_state hydrated from disk (chats with live or owed work)',
    );
    // A turn parked on credit is held from the first frame this host sends:
    // reporting the chat idle until its resume runs would read as finished.
    for (const m of metas) {
      const head = m.pendingTurn;
      if (head?.waitingFor === 'credit' && this.host.chatState.loaded(m.chatId)) {
        this.host.owed.restoreParked(m.chatId, 'credit', head);
      }
    }
    this.resendLogTails(metas);
    this.startLiveListTrim();
    // Persisted wakes re-arm and any that came due while the host was down fire (spec/02 § Self-wake).
    if (options.deferWorkUntilReconciled) {
      this.deferredStartupWork = metas;
      const onDisk = new Set(this.host.durableTurns ? listTurnDirs(this.host.durableTurns) : []);
      for (const m of metas) {
        if (
          onDisk.has(m.chatId) ||
          m.pendingTurn !== undefined ||
          this.host.chatLog.openTurns(m.chatId).length > 0
        ) {
          this.awaitingRecovery.add(m.chatId);
        }
      }
    } else {
      this.startHydratedWork(metas);
    }
  }

  /** A host killed between writing the log and handing an entry to the outbox owes the server that entry: the last few records of every loaded chat are offered again, and a duplicate is taken as one. */
  private resendLogTails(metas: ChatMeta[]): void {
    if (!this.host.recordOnly) return;
    for (const m of metas) {
      if (!this.host.chatState.loaded(m.chatId) || this.host.chatState.get(m.chatId)?.subagent)
        continue;
      const tail = this.host.chatLog.read(m.chatId).slice(-LOG_TAIL_RESENT);
      const entries = recordEntries(m.chatId, tail, {
        rehydrate: (result) => this.host.chatLog.rehydrate(result),
        onUnreadable: (seq, err) =>
          this.host.logger.warn(
            { chatId: m.chatId, seq, err: err.message },
            'log tail: a tool result whose stored body is missing is sent as a reference',
          ),
      });
      for (const entry of entries) this.host.recordOnly(entry);
    }
  }

  /** The chats start-up loads: the live list's, or — with no list yet — a full scan builds it. */
  private metasToLoadAtStart(): ChatMeta[] {
    const listed = this.host.liveChats.load();
    if (listed !== undefined) {
      const metas: ChatMeta[] = [];
      for (const chatId of listed) {
        const m = this.readMetaForOpen(chatId);
        if (m) metas.push(m);
      }
      return metas;
    }
    this.host.logger.warn(
      {},
      'no live-chats list yet: scanning every chat once to build it (first start with lazy chat loading)',
    );
    const all = this.host.metaStore.list();
    for (const u of this.host.metaStore.unreadable()) {
      this.host.logger.error(
        { chatId: u.chatId, path: u.path, error: u.error },
        'hydrate: meta.json unreadable; chat not loaded (fix or remove the file, then restart the host)',
      );
    }
    const live = all.filter(
      (m) => metaHasLiveWork(m) || this.host.pending.hasScheduledWork(m.chatId),
    );
    this.host.liveChats.reset(live.map((m) => m.chatId));
    return live;
  }

  /** A chat's meta for loading, or undefined if it has none; an unreadable one is logged, not thrown. */
  private readMetaForOpen(chatId: string): ChatMeta | undefined {
    try {
      return this.host.metaStore.read(chatId);
    } catch (err) {
      this.host.logger.error(
        { chatId, err: (err as Error).message },
        'hydrate: meta.json unreadable; chat not loaded (fix or remove the file, then restart the host)',
      );
      return undefined;
    }
  }

  /** Open one chat nothing had asked for yet (the loader behind `chatState.get`), loaded as at start-up with whatever it owed resumed. */
  openChat(chatId: string): ChatState | undefined {
    if (this.opening.has(chatId)) return undefined;
    const meta = this.readMetaForOpen(chatId);
    if (!meta) return undefined;
    this.opening.add(chatId);
    try {
      this.loadChats([meta]);
      if (!this.host.chatState.loaded(chatId)) return undefined;
      if (metaHasLiveWork(meta)) {
        this.host.logger.warn(
          { chatId },
          'chat with owed work was not on the live list; loaded on demand and resumed',
        );
      }
      this.startHydratedWork([meta], true);
      return this.host.chatState.loaded(chatId);
    } finally {
      this.opening.delete(chatId);
    }
  }

  /** Is this chat holding work the host must keep an eye on? */
  private hasLiveWork(chatId: string): boolean {
    if (this.host.turnControl.isRunning(chatId) || this.host.pumping.has(chatId)) return true;
    if (this.host.owed.isOwed(chatId)) return true;
    const meta = this.readMetaForOpen(chatId);
    if (!meta) return false;
    return metaHasLiveWork(meta) || this.host.pending.hasScheduledWork(chatId);
  }

  /** Drop chats from the live list that no longer have work. */
  trimLiveChats(): void {
    for (const chatId of this.host.liveChats.list()) {
      if (!this.hasLiveWork(chatId)) this.host.liveChats.remove(chatId);
    }
  }

  private startLiveListTrim(): void {
    this.sweeps.every('liveTrim', 30_000, () => {
      try {
        this.trimLiveChats();
      } catch (err) {
        this.host.logger.error({ err }, 'live-chats list trim failed');
      }
    });
  }

  /** Chats start-up and the wake and watch timers look after: the live list, plus anything loaded. */
  liveChatIds(): string[] {
    return this.host.liveChats.list();
  }

  /** Load these chats' state and history positions. */
  private loadChats(metas: ChatMeta[]): void {
    for (let i = 0; i < metas.length; i++) metas[i] = this.reconcileFolder(metas[i]!);
    this.host.chatState.hydrate(metas);
    // Mark every restored chat as hydrated-from-disk: its next query is a
    // RESUME and must carry a sessionId (F1).
    for (const m of metas) this.hydratedFromDisk.add(m.chatId);
    for (const m of metas) this.stampMissingPermissionMode(m.chatId);
    // Seq resumes above everything any store remembers (spec/02-host.md § Sequence durability); opening the log repairs a torn last record and closes a turn the previous process never ended.
    const repaired: Array<{ chatId: string; droppedBytes: number }> = [];
    for (const m of metas) {
      const state = this.host.chatState.get(m.chatId);
      if (!state) continue;
      const persisted = this.host.metaStore.readSeq(m.chatId);
      const floor = Math.max(state.nextSeq, persisted ?? 0);
      try {
        // A turn the log holds open is left for restart resume: one whose runner
        // survived is carried on, any other is closed there as interrupted.
        const opened = this.host.chatLog.hydrate(m.chatId, floor);
        state.nextSeq = opened.nextSeq;
        if (opened.repaired) {
          repaired.push({ chatId: m.chatId, droppedBytes: opened.repaired.droppedBytes });
        }
        // Finished chats are cold storage; a replay or append reopens one. Owed turns stay hot for restart recovery.
        if (m.pendingTurn === undefined && this.host.chatLog.openTurns(m.chatId).length === 0) {
          this.host.chatLog.close(m.chatId);
        }
      } catch (err) {
        // One unreadable log must not keep every other chat from loading. The
        // chat still loads; its next write fails loudly (history_write_failed).
        state.nextSeq = floor;
        this.host.logger.error(
          { chatId: m.chatId, err: (err as Error).message },
          'hydrate: history log could not be opened',
        );
      }
    }
    // Say so in the chat: a record was lost, and the reader should know.
    for (const r of repaired) {
      this.host.events.notice(
        r.chatId,
        'The end of this chat’s history was cut short by an unclean shutdown; ' +
          `an incomplete last record (${r.droppedBytes} bytes) was dropped.`,
        { error: true },
      );
    }
    // Chats from before `preview` existed recover a snippet of their first user message; one whose transcript cannot be read keeps its folder label.
    for (const m of metas) {
      const state = this.host.chatState.get(m.chatId);
      if (!state || state.preview !== null) continue;
      const snippet = this.firstUserPreviewFromHistory(m.chatId);
      if (snippet === null) continue;
      state.preview = snippet;
      this.host.metaStore.update(m.chatId, (meta) => ({
        ...meta,
        preview: snippet,
        updatedAt: meta.updatedAt,
      }));
    }
    // A snooze that lapsed while the host was down clears now; an until-complete one is left as it was.
    for (const m of metas) this.host.snooze.rearm(m.chatId);
  }

  /** Release work after the server has retired chats taken over while offline. */
  resumeAfterReconciliation(): void {
    const pending = this.deferredStartupWork;
    if (!pending) return;
    this.deferredStartupWork = undefined;
    this.startHydratedWork(pending);
  }

  private startHydratedWork(metas: ChatMeta[], onDemand = false): void {
    const owned = metas.filter((m) => this.host.chatState.loaded(m.chatId));
    // A chat cut off before an earlier restart is still interrupted until its
    // user continues it.
    for (const m of owned) {
      if (m.interrupted === true) this.host.owed.restoreInterrupted(m.chatId);
    }
    this.hideArchivedWithLiveWork(owned);
    // Owed turns first: resending one marks the chat busy, so an overdue wake loaded after it is held. Held chats are released first so the resend is not itself held.
    const held = onDemand ? [] : [...this.awaitingRecovery];
    if (!onDemand) this.awaitingRecovery.clear();
    this.resumeInterruptedTurns(owned, !onDemand);
    // What reached these chats meanwhile went back to the server's queue; telling it
    // the facts again is what hands it on.
    for (const chatId of held) this.host.hostFacts.emit(chatId, true);
    const ownedIds = owned.map((m) => m.chatId);
    this.host.wake.loadAll(ownedIds);
    this.host.watch.loadAll(ownedIds);
    this.host.goals.resumeDeferred(owned.map((m) => m.chatId));
  }

  /** Chats archived before archiving meant stopped (2026-09-28) may still own work: they move to Hidden (spec/04) before wakes re-arm. Finds nothing on a host that has run since. */
  private hideArchivedWithLiveWork(metas: ChatMeta[]): void {
    for (const m of metas) {
      const state = this.host.chatState.get(m.chatId);
      if (!state || state.status !== 'archived') continue;
      const live = this.host.pending.hasScheduledWork(m.chatId) || m.pendingTurn !== undefined;
      if (!live) continue;
      state.status = 'active';
      state.archivedAt = null;
      state.hidden = true;
      this.host.metaStore.update(m.chatId, (meta) => ({
        ...meta,
        status: 'active',
        archivedAt: null,
        hidden: true,
        updatedAt: meta.updatedAt,
      }));
      this.host.logger.info({ chatId: m.chatId }, 'archived chat with live work moved to Hidden');
    }
  }

  /** Restart catch-up for turns (`restartResume.ts`): put back what the previous host still owed. */
  resumeInterruptedTurns(metas: ChatMeta[], retireLeftovers = true): void {
    const reattached = resumeAfterRestart(this.restartResumeHost(), metas, retireLeftovers);
    // Only the chats resumed in this pass: another chat's resume may still be waiting.
    for (const { chatId } of metas) {
      const open = this.host.chatLog.leftOpenTurns(chatId);
      if (open.length === 0) continue;
      const carried = reattached.has(chatId) ? open.at(-1) : undefined;
      for (const turn of open)
        if (turn !== carried) this.host.chatLog.closeInterrupted(chatId, turn);
      // A turn nothing carries on and nothing owes reads Interrupted.
      if (
        carried === undefined &&
        !this.host.owed.isOwed(chatId) &&
        this.host.chatState.get(chatId)?.status !== 'deleted'
      ) {
        this.host.owed.markInterrupted(chatId);
      }
    }
  }

  private restartResumeHost(): RestartResumeHost {
    this.restartHost ??= {
      hostId: this.host.hostId,
      logger: this.host.logger,
      durableTurns: this.host.durableTurns,
      metaStore: this.host.metaStore,
      now: () => this.host.now(),
      emit: (e) => this.host.events.emit(e),
      restoreCreditPark: (chatId, turn) => this.host.owed.restoreParked(chatId, 'credit', turn),
      reattachOwedTurn: (chatId, turn, localId) =>
        this.refuseVisibly(
          chatId,
          this.host.owed.reattach(chatId, turn, localId, {
            message: turn.message,
            ...(turn.fork ? { fork: turn.fork } : {}),
            ...(turn.origin ? { origin: turn.origin } : {}),
            ...(turn.retryOfSeq !== undefined ? { retryOfSeq: turn.retryOfSeq } : {}),
            ...(turn.jobTrigger ? { jobTrigger: turn.jobTrigger } : {}),
          }),
        ),
      owedTurnNotReattached: (chatId, turn, localId, { cutOff }) => {
        if (turn.waitingFor === 'retry')
          this.host.events.notice(chatId, 'Host restarted, retrying');
        const anchorSeq = turn.retryOfSeq ?? this.host.chatLog.drawnSeqOf(chatId, localId);
        this.refuseVisibly(
          chatId,
          this.host.owed.resend(chatId, turn, localId, {
            refused: turn.waitingFor !== undefined,
            ...(turn.waitingFor === 'retry' ? { retrying: true } : {}),
            // The persisted record may predate the message being drawn; the log
            // is what says whether it was.
            ...(anchorSeq !== undefined ? { anchorSeq } : {}),
            ...(cutOff ? { cutOff: true } : {}),
            head: turn,
          }),
        );
      },
      turnUnderway: (chatId) => this.host.pumping.has(chatId) || this.host.runs.has(chatId),
      hasOpenTurn: (chatId) => this.host.chatLog.leftOpenTurns(chatId).length > 0,
      turnFinished: (chatId, localId) => this.host.chatLog.turnFinished(chatId, localId),
    };
    return this.restartHost;
  }

  /** An owed turn's send that fails to start is said in the chat, not only the log: an idle chat with no word reads as finished. */
  refuseVisibly(chatId: string, sending: Promise<void> | undefined): void {
    void sending?.catch((err: unknown) => {
      const reason = err instanceof Error ? err.message : String(err);
      this.host.logger.error({ chatId, err }, 'owed turn: could not be sent');
      this.host.refusals.fail(chatId, 'sdk_error', `The turn could not be restarted: ${reason}`);
    });
  }

  /** One-line preview from the first user message of the transcript, backfilling chats from before `preview` existed; null when unreadable. */
  private firstUserPreviewFromHistory(chatId: string): string | null {
    try {
      const hist = this.host.readHistory({ chatId, fromSeq: 0, limit: 20 });
      for (const ev of hist.events) {
        if (ev.type !== 'chat.message') continue;
        if ((ev as { role?: string }).role !== 'user') continue;
        const content = (ev as { content?: unknown }).content;
        if (typeof content !== 'string') continue;
        const snippet = makePreviewSnippet(content);
        if (snippet !== null) return snippet;
      }
    } catch {
      // Unreadable transcript — keep the folder-derived label.
    }
    return null;
  }
}
