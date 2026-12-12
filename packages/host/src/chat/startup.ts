import { makePreviewSnippet } from './prompt.js';
import { listTurnDirs } from '../durableTurn.js';
import { existsSync } from 'node:fs';
import { chatDirOf, ChatMeta } from '../meta.js';
import { anyLedgerOwes } from '../session/ledger.js';
import { type ChatState } from '../chatState.js';
import type { ChatPart } from './context.js';
import { KeyedTimers } from './keyedTimers.js';
import { metaHasLiveWork } from '../liveChats.js';
import { resumeAfterRestart, type RestartResumeHost } from '../restartResume.js';
import { recordEntries } from '../recordEntries.js';

/** How many records at the end of a chat's log are re-offered to the server at start. */
const LOG_TAIL_RESENT = 6;

export type StartupHost = ChatPart<
  | 'chatLog'
  | 'liveChats'
  | 'running'
  | 'recovery'
  | 'pending'
  | 'turnControl'
  | 'runs'
  | 'permissionMode'
  | 'snooze'
  | 'wake'
  | 'watch'
  | 'goals'
  | 'hostFacts'
  | 'refusals'
  | 'delegates'
  | 'readHistory'
  | 'sessionTurns'
  | 'pump',
  'hostId' | 'durableTurns' | 'recordOnly'
>;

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
      if (head?.waitingFor !== undefined && this.host.chatState.loaded(m.chatId)) {
        this.host.recovery.restoreParked(m.chatId, head);
      }
    }
    this.resendLogTails(metas);
    this.host.running.start();
    this.startLiveListTrim();
    // Persisted wakes re-arm and any that came due while the host was down fire (spec/02 § Self-wake).
    if (options.deferWorkUntilReconciled) {
      this.deferredStartupWork = metas;
      const onDisk = new Set(
        this.host.opts.durableTurns ? listTurnDirs(this.host.opts.durableTurns) : [],
      );
      for (const m of metas) {
        const dirs = this.host.sessionTurns.handles(m.chatId)
          ? this.host.sessionTurns.runnerDirs(m.chatId)
          : [m.chatId];
        if (
          dirs.some((dir) => onDisk.has(dir)) ||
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
    if (!this.host.opts.recordOnly) return;
    for (const m of metas) {
      if (!this.host.chatState.loaded(m.chatId) || this.host.chatState.get(m.chatId)?.subagent)
        continue;
      const tail = this.host.chatLog.readTail(m.chatId, LOG_TAIL_RESENT);
      const entries = recordEntries(m.chatId, tail, {
        rehydrate: (result) => this.host.chatLog.rehydrate(result),
        onUnreadable: (seq, err) =>
          this.host.logger.warn(
            { chatId: m.chatId, seq, err: err.message },
            'log tail: a tool result whose stored body is missing is sent as a reference',
          ),
      });
      for (const entry of entries) this.host.opts.recordOnly(entry);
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
      (m) =>
        metaHasLiveWork(m) ||
        this.host.pending.hasScheduledWork(m.chatId) ||
        anyLedgerOwes(chatDirOf(this.host.metaStore, m.chatId)),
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
    if (this.host.turnControl.isRunning(chatId) || this.host.pump.pumping.has(chatId)) return true;
    if (this.host.recovery.isOwed(chatId) || this.host.sessionTurns.owes(chatId)) return true;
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
      const text =
        'The end of this chat’s history was cut short by an unclean shutdown; ' +
        `an incomplete last record (${r.droppedBytes} bytes) was dropped.`;
      this.host.events.notice(r.chatId, text, { type: 'notice', text });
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
    this.host.goals.resume(owned.map((m) => m.chatId));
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
    const { host } = this;
    const sessions = metas.filter((m) => host.sessionTurns.handles(m.chatId));
    const rest = metas.filter((m) => !host.sessionTurns.handles(m.chatId));
    const reattached = resumeAfterRestart(
      this.restartResumeHost(),
      rest,
      retireLeftovers,
      new Set(sessions.flatMap((m) => host.sessionTurns.runnerDirs(m.chatId))),
    );
    for (const { chatId } of rest) this.closeOpenTurns(chatId, reattached.has(chatId));
    for (const { chatId } of sessions) {
      host.sessionTurns.resume(chatId).then(
        (carried) => this.closeOpenSessionTurns(chatId, carried),
        (err: unknown) => {
          const reason = err instanceof Error ? err.message : String(err);
          host.logger.error({ chatId, err }, 'resume: the chat session could not be picked up');
          host.refusals.fail(chatId, 'sdk_error', `The turn could not be restarted: ${reason}`);
        },
      );
    }
  }

  /** The log's open turns that nothing carries on were stopped with the process that ran them. */
  private closeOpenTurns(chatId: string, carriedOn: boolean): void {
    const open = this.host.chatLog.leftOpenTurns(chatId);
    this.closeUncarried(chatId, open, carriedOn && open.length > 0 ? [open.at(-1)!] : []);
  }

  /** The same for a chat on sessions, where each branch whose runner survived carries on its own last open turn. */
  private closeOpenSessionTurns(chatId: string, carriedBranches: ReadonlySet<string>): void {
    const open = this.host.chatLog.leftOpenTurns(chatId);
    const carried = [...carriedBranches].flatMap((branchId) => {
      const last = open.filter((t) => t.branchId === branchId).at(-1);
      return last === undefined ? [] : [last];
    });
    this.closeUncarried(chatId, open, carried);
  }

  private closeUncarried(
    chatId: string,
    open: ReadonlyArray<{ turnId: string; branchId: string }>,
    carried: ReadonlyArray<{ turnId: string; branchId: string }>,
  ): void {
    if (open.length === 0) return;
    for (const turn of open)
      if (!carried.includes(turn)) this.host.chatLog.closeInterrupted(chatId, turn);
    if (
      carried.length === 0 &&
      !this.host.recovery.isOwed(chatId) &&
      !this.host.sessionTurns.owes(chatId) &&
      this.host.chatState.get(chatId)?.status !== 'deleted'
    ) {
      this.host.refusals.errored(chatId, 'turn_stopped', '');
      this.host.delegates.onTurnSettled(chatId);
    }
  }

  private restartResumeHost(): RestartResumeHost {
    this.restartHost ??= {
      hostId: this.host.opts.hostId,
      logger: this.host.logger,
      durableTurns: this.host.opts.durableTurns,
      metaStore: this.host.metaStore,
      now: () => this.host.now(),
      emit: (e) => this.host.events.emit(e),
      restorePark: (chatId, turn) => this.host.recovery.restoreParked(chatId, turn),
      reattachOwedTurn: (chatId, turn, localId) =>
        this.refuseVisibly(
          chatId,
          this.host.recovery.reattach(chatId, turn, localId, {
            message: turn.message,
            ...(turn.fork ? { fork: turn.fork } : {}),
            ...(turn.origin ? { origin: turn.origin } : {}),
            ...(turn.retryOfSeq !== undefined ? { retryOfSeq: turn.retryOfSeq } : {}),
            ...(turn.jobTrigger ? { jobTrigger: turn.jobTrigger } : {}),
            ...(turn.goalTrigger ? { goalTrigger: turn.goalTrigger } : {}),
          }),
        ),
      owedTurnNotReattached: (chatId, turn, localId) => {
        // A message the log never drew was not started: its first delivery is still owed.
        // One it drew died with its process, and `resumeInterruptedTurns` reports that.
        if ((turn.retryOfSeq ?? this.host.chatLog.drawnSeqOf(chatId, localId)) !== undefined)
          return;
        this.refuseVisibly(
          chatId,
          this.host.recovery.resend(chatId, turn, localId, { head: turn }),
        );
      },
      turnUnderway: (chatId) => this.host.pump.pumping.has(chatId) || this.host.runs.has(chatId),
      turnFinished: (chatId, localId) => this.host.chatLog.turnFinished(chatId, localId),
      turnEnded: (chatId, localId) => this.host.chatLog.turnOutcome(chatId, localId) !== undefined,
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
