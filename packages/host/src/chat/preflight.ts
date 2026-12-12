import { existsSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  ChatErrorCode,
  SPECIAL_THREAD_IDS,
  providerDescriptor,
  requireKnown,
  retiredModelNotice,
  type ChatMessageEvent,
  type SystemLine,
} from '@patch/wire';
import { HistoryWriteError } from '../chatLog.js';
import { lastAssistantMessage, type ChatState } from '../chatState.js';
import { survivingTurn } from '../durableTurn.js';
import { checkChatFolderAccess } from '../folderAccess.js';
import { harnessOfModel, harnessOfSessionId, harnessTraitsForModel } from '../harnesses.js';
import { persistedUserContent } from '../history.js';
import type { OAuthCheckResult } from '../hostOptions.js';
import { extractNotes, noteFor } from '../notes.js';
import { chatDirOf } from '../meta.js';
import type { ChatContext, ChatPart } from './context.js';
import { makePreviewSnippet } from './prompt.js';
import type { TurnRun } from './turnRun.js';

/** The note a fresh Manager session starts with: every chat that is open. */
export const openChatsNote = (roster: string): string => noteFor('note.open-chats', { roster });

export type PreflightHost = ChatPart<
  | 'accounts'
  | 'admission'
  | 'attachments'
  | 'branches'
  | 'chatLog'
  | 'delegates'
  | 'goals'
  | 'recovery'
  | 'parks'
  | 'refusals'
  | 'snooze'
  | 'specialThread'
  | 'startup'
  | 'turnControl'
  | 'turnOrigins'
  | 'sessionProbe'
  | 'titles'
  | 'chatEvents'
  | 'abandonTurnOnHistoryFailure'
  | 'pump',
  | 'hostId'
  | 'accountService'
  | 'durableTurns'
  | 'sdkBackendKind'
  | 'darkWake'
  | 'userEnv'
  | 'openChatsRoster'
  | 'onDrawnTurnStarted'
>;

/** What a chat's agent process is started with once it has cleared its gates. */
export type ProcessCleared = Omit<Cleared, 'deliverDrawn'>;

type TurnIds = ReturnType<ChatContext['branches']['userTurnIds']>;

/** What a turn that cleared its gates goes on with. */
export interface Cleared {
  state: ChatState;
  oauth: Extract<OAuthCheckResult, { ok: true }>;
  /** Set when the account is at a cap Patch enforces: the turn meets the limit as if the provider had refused it. */
  refusedAtLimit: { accountId?: string; reason: string } | undefined;
  /** The seq of a user message already drawn into the log but never received. */
  deliverDrawn: number | undefined;
}

/**
 * Every gate a turn passes before it is recorded as started. Refusing one gives the chat back and
 * says why in the chat, so the turn ends with `false`; clearing them all holds the chat for the turn.
 */
export class Preflight {
  constructor(private readonly host: PreflightHost) {}

  async check(run: TurnRun): Promise<Cleared | false> {
    const { host } = this;
    const { chatId, localId, policy } = run;
    const deliverDrawn = policy.settlesChat ? host.recovery.takeDrawn(chatId, localId) : undefined;
    run.anchorSeq = deliverDrawn ?? run.req.retryOfSeq;
    /* v8 ignore next 3 -- defensive invariant only: every path into runQuery (runTurnsFrom / drainQueue / a side branch's line) is serialized behind a synchronous check with no `await` in between, so a second runQuery for the same track can never observe an existing aborter. Unreachable via the public API. */
    if (host.turnControl.runOf(chatId, run.track) !== undefined) {
      throw new Error(`runQuery: chat ${chatId} is already running`);
    }
    const state = host.chatState.get(chatId);
    if (!state) throw new Error(`runQuery: unknown chatId ${chatId}`);
    if (policy.settlesChat) host.delegates.rearm(chatId);

    // The retired local-model loop keeps its history but cannot continue (spec/02): say so, never run it elsewhere.
    const retired = retiredModelNotice(state.model);
    if (retired)
      return this.refuse(run, { code: 'model_retired', message: retired.message }, false);
    if (policy.settlesChat) {
      this.noteStarting(run, state);
      if (chatId === SPECIAL_THREAD_IDS.manager && !run.fork) await this.noteManager(run, state);
    }

    // A chat hydrated after its folder was deleted must not hand the SDK a bad cwd (spec/04 ## Resume).
    if (!existsSync(state.folder) || !statSync(state.folder).isDirectory()) {
      this.fail(run, 'folder_missing', `chat folder no longer exists: ${state.folder}`);
      return false;
    }

    const envProblem = host.opts.userEnv?.refusal();
    if (envProblem !== undefined) {
      this.fail(run, 'sdk_error', envProblem);
      return false;
    }

    if (policy.settlesChat && !this.onActiveTrack(run, state)) return false;

    // Held before the first await, so a stop issued before the SDK call still finds the turn.
    host.turnControl.begin(chatId, run.abort, run.track, run);
    run.starting = true;
    const refuseHeld = (refuse: () => false): false => {
      host.turnControl.abandon(chatId, run.track);
      return refuse();
    };

    // macOS holds the first read of ~/Documents, ~/Desktop and ~/Downloads until the user answers a privacy prompt.
    const folderAdvice =
      process.platform === 'darwin' ? await checkChatFolderAccess(state.folder) : null;
    if (folderAdvice !== null && !run.abort.signal.aborted) {
      return refuseHeld(() => {
        this.fail(run, 'sdk_error', folderAdvice);
        return false;
      });
    }

    const { darkWake } = host.opts;
    if (policy.settlesChat && darkWake !== undefined && !(await darkWake.isFullyAwake())) {
      await host.pump.holdUntilFullyAwake(chatId, darkWake, run.abort.signal);
    }

    const { oauth, refusedAtLimit } = await this.resolveAccount(
      chatId,
      state,
      localId,
      policy.settlesChat,
    );
    if (run.abort.signal.aborted) {
      return refuseHeld(() => (policy.settlesChat ? host.refusals.idle(chatId) : false));
    }
    if (!oauth.ok && oauth.code !== undefined) {
      const { code, reason } = oauth;
      return refuseHeld(() => {
        host.logger.warn({ chatId, reason }, 'runQuery refused');
        return this.refuse(run, { code, message: reason });
      });
    }
    if (!oauth.ok) {
      const { reason } = oauth;
      return refuseHeld(() => this.refuse(run, this.signedOutRefusal(chatId, state, reason)));
    }
    if (
      state.sessionId !== undefined &&
      state.sessionAccountId !== undefined &&
      oauth.accountId !== undefined &&
      state.sessionAccountId !== oauth.accountId
    ) {
      host.logger.info(
        { chatId, sessionId: state.sessionId, runningOn: oauth.accountId },
        'account changed — resuming the same provider session on the new account',
      );
    }
    return { state, oauth, refusedAtLimit, deliverDrawn };
  }

  /**
   * OAuth gate (spec/10-auth.md): none is a refusal, never an API-key fallback, and the chat stays idle, not errored.
   * A cap Patch enforces is reported as a refusal the turn meets as if the provider had said it.
   */
  private async resolveAccount(
    chatId: string,
    state: ChatState,
    localId: string | undefined,
    settlesChat: boolean,
  ): Promise<{ oauth: OAuthCheckResult; refusedAtLimit: Cleared['refusedAtLimit'] }> {
    const { host } = this;
    const credential = await host.opts.accountService.resolveCredential(state.model, {
      chatId,
      ...(state.preferredAccountId !== undefined
        ? { preferredAccountId: state.preferredAccountId }
        : {}),
      ...(state.sessionId !== undefined && state.sessionAccountId !== undefined
        ? { sessionAccountId: state.sessionAccountId }
        : {}),
      ...(host.accounts.runsOnAnyAccount(chatId) ? { anyAccount: true } : {}),
    });
    const refusedAtLimit =
      !credential.ok && credential.limit !== undefined
        ? { ...credential.limit, reason: credential.reason }
        : undefined;
    const oauth: OAuthCheckResult =
      refusedAtLimit !== undefined
        ? { ok: true, accessToken: '', accountId: refusedAtLimit.accountId }
        : credential;
    if (oauth.ok && settlesChat) {
      const previous = host.accounts.ranOn.get(chatId);
      const carriedOn =
        localId !== undefined && host.opts.durableTurns
          ? survivingTurn(host.opts.durableTurns, chatId, localId)?.accountId
          : undefined;
      host.accounts.setRanOn(chatId, carriedOn ?? oauth.accountId);
      if (
        carriedOn === undefined &&
        refusedAtLimit === undefined &&
        previous !== undefined &&
        oauth.accountId !== undefined &&
        previous !== oauth.accountId
      ) {
        this.sayAccountSwitch(chatId, state.model, previous, oauth.accountId);
      }
    }
    return { oauth, refusedAtLimit };
  }

  /**
   * Everything that must hold before a branch's agent process is started. Refusing says why where the process
   * lives (in the chat, or only on a side `track`) and returns false; clearing it returns what the process is
   * started with.
   */
  async gateProcess(
    chatId: string,
    signal: AbortSignal,
    track: string | undefined,
    /** The id of a surviving runner this process takes over, which keeps the account it ran on. */
    survivorId?: string,
  ): Promise<ProcessCleared | false> {
    const { host } = this;
    const state = host.chatState.get(chatId);
    if (!state) throw new Error(`gateProcess: unknown chatId ${chatId}`);
    // The retired local-model loop keeps its history but cannot continue (spec/02): say so, never run it elsewhere.
    const retired = retiredModelNotice(state.model);
    if (retired)
      return this.refuseStart(
        chatId,
        track,
        { code: 'model_retired', message: retired.message },
        false,
      );
    if (!existsSync(state.folder) || !statSync(state.folder).isDirectory()) {
      return this.failOn(
        chatId,
        track,
        'folder_missing',
        `chat folder no longer exists: ${state.folder}`,
      );
    }
    const envProblem = host.opts.userEnv?.refusal();
    if (envProblem !== undefined) return this.failOn(chatId, track, 'sdk_error', envProblem);
    const folderAdvice =
      process.platform === 'darwin' ? await checkChatFolderAccess(state.folder) : null;
    if (folderAdvice !== null) return this.failOn(chatId, track, 'sdk_error', folderAdvice);
    const { darkWake } = host.opts;
    if (darkWake !== undefined && !(await darkWake.isFullyAwake())) {
      await host.pump.holdUntilFullyAwake(chatId, darkWake, signal);
    }
    if (signal.aborted) return this.idleStart(chatId, track);
    const { oauth, refusedAtLimit } = await this.resolveAccount(
      chatId,
      state,
      survivorId,
      track === undefined,
    );
    if (signal.aborted) return this.idleStart(chatId, track);
    if (!oauth.ok && oauth.code !== undefined) {
      const { code, reason } = oauth;
      host.logger.warn({ chatId, reason }, 'runQuery refused');
      return this.refuseStart(chatId, track, { code, message: reason });
    }
    if (!oauth.ok) {
      return this.refuseStart(chatId, track, this.signedOutRefusal(chatId, state, oauth.reason));
    }
    if (track === undefined) this.retireOrphanedSession(chatId, state);
    return { state, oauth, refusedAtLimit };
  }

  /** A refused start, said in the chat when the process is the chat's own, otherwise only on its side track. */
  private refuseStart(
    chatId: string,
    track: string | undefined,
    error: { code: ChatErrorCode; message: string },
    remember = true,
  ): false {
    const { host } = this;
    if (track === undefined) return host.refusals.refuse(chatId, error, remember);
    const ctx = { branchId: track, track, quiet: true };
    host.chatEvents.emit(
      { type: 'chat.error', chatId, error, seq: host.chatEvents.nextSeq(chatId, ctx) },
      { ctx },
    );
    return false;
  }

  /** Fail the chat, or only its side `track`, before its process runs. */
  failOn(chatId: string, track: string | undefined, code: ChatErrorCode, message: string): false {
    if (track !== undefined) return this.refuseStart(chatId, track, { code, message });
    this.host.refusals.fail(chatId, code, message);
    return false;
  }

  /** A start stopped before it began leaves the chat as it was. */
  private idleStart(chatId: string, track: string | undefined): false {
    return track === undefined ? this.host.refusals.idle(chatId) : false;
  }

  /** A turn as the session reaches it: it holds its track and is on the record. False when it could not be recorded. */
  beginSessionTurn(run: TurnRun): { turnIds: TurnIds } | false {
    const { host } = this;
    const state = host.chatState.get(run.chatId);
    if (!state) throw new Error(`beginSessionTurn: unknown chatId ${run.chatId}`);
    if (run.policy.settlesChat) {
      host.delegates.rearm(run.chatId);
      this.noteStarting(run, state);
    }
    host.turnControl.begin(run.chatId, run.abort, run.track, run);
    return this.start(run, state, run.req.drawnSeq);
  }

  /** The chat's own turn is about to start: it is the chat's preview and title, and the Manager's fresh session carries its recent past. */
  private noteStarting(run: TurnRun, state: ChatState): void {
    const { host } = this;
    const { chatId } = run;
    host.delegates.onTurnStarting(chatId);

    // The first message's snippet is the chat's durable `preview`, labelling otherwise-unnamed sidebar rows.
    if (state.preview === null) {
      const snippet = makePreviewSnippet(run.prompt);
      if (snippet !== null) {
        state.preview = snippet;
        host.metaStore.update(chatId, (m) => ({
          ...m,
          preview: snippet,
          updatedAt: host.now(),
        }));
        host.emitState(chatId);
      }
    }

    host.titles.generate(chatId, run.prompt);
  }

  /** The Manager's session carries a bounded window; past it a fresh one starts, with the recent conversation as a note (spec/06). */
  private async noteManager(run: TurnRun, state: ChatState): Promise<void> {
    run.prompt = (await this.managerPrefix(run.chatId, state)) + run.prompt;
  }

  /** What the Manager's message is read after: its prompt, and on a fresh session every open chat. A roster that cannot be read fails the turn. */
  async managerPrefix(chatId: string, state: ChatState): Promise<string> {
    const { host } = this;
    const before = host.specialThread.beforeTurn(chatId);
    if (state.sessionId || !host.opts.openChatsRoster) return before;
    return openChatsNote(await host.opts.openChatsRoster()) + before;
  }

  /** The chat's own turn writes to its active track and resumes a session that is still there. False when it is refused. */
  private onActiveTrack(run: TurnRun, state: ChatState): boolean {
    const { host } = this;
    const { chatId, fork } = run;
    if (fork) host.admission.forkWaiting.delete(chatId);
    if (!fork) {
      const meta = host.metaStore.read(chatId);
      const activeBranch = meta?.activeBranchId;
      const writingTo = host.events.branchIdFor(chatId);
      if (
        activeBranch !== undefined &&
        activeBranch !== writingTo &&
        !host.admission.forkWaiting.has(chatId)
      ) {
        if (!this.reactivateUnrunTrack(chatId)) {
          this.fail(
            run,
            'sdk_error',
            `history would be written to track ${writingTo} but the chat's active track is ${activeBranch}; refusing to write to an inactive track`,
          );
          return false;
        }
      }
    }

    this.retireOrphanedSession(chatId, state);
    return true;
  }

  /**
   * A fork cut off before it ran leaves an active track nothing can land on: the track being resumed is
   * made the active one again, or every later message is refused. Says whether it did.
   */
  reactivateUnrunTrack(chatId: string): boolean {
    const { host } = this;
    const meta = host.metaStore.read(chatId);
    const activeBranch = meta?.activeBranchId;
    const writingTo = host.events.branchIdFor(chatId);
    const sessionOf = (id: string) => meta?.branches?.find((b) => b.branchId === id);
    if (
      activeBranch === undefined ||
      activeBranch === writingTo ||
      !sessionOf(activeBranch) ||
      sessionOf(activeBranch)?.sessionId ||
      !sessionOf(writingTo)?.sessionId
    )
      return false;
    host.logger.warn(
      { chatId, abandoned: activeBranch, resumed: writingTo },
      'active track is a fork that never ran; reactivating the track being resumed',
    );
    host.metaStore.update(chatId, (m) => ({
      ...m,
      activeBranchId: writingTo,
      updatedAt: host.now(),
    }));
    host.branches.emit(chatId);
    host.emitState(chatId);
    return true;
  }

  /** The real SDK's `query({ resume })` hangs on a resume id with no transcript: start fresh instead (spec/04 ## Resume). */
  private retireOrphanedSession(chatId: string, state: ChatState): void {
    const { host } = this;
    const isResume = host.startup.hydratedFromDisk.has(chatId);
    if (
      isResume &&
      host.opts.sdkBackendKind === 'real' &&
      typeof state.sessionId === 'string' &&
      state.sessionId.length > 0 &&
      !host.sessionProbe.hasSession({
        folder: state.folder,
        sessionId: state.sessionId,
        chatDir: chatDirOf(host.metaStore, chatId),
      })
    ) {
      host.logger.warn(
        { chatId, orphanedSessionId: state.sessionId, folder: state.folder },
        'resume session id has no transcript on disk (mock-origin or pruned); ' +
          'the session is gone, so this turn starts a fresh one',
      );
      host.specialThread.retireSession(chatId, { why: 'its session is no longer on this host' });
    }
  }

  /** A refusal said where the turn lives: in the chat, or only on its own track. */
  private refuse(
    run: TurnRun,
    error: { code: ChatErrorCode; message: string },
    remember = true,
  ): false {
    if (run.policy.settlesChat) return this.host.refusals.refuse(run.chatId, error, remember);
    run.events.emit({ type: 'chat.error', chatId: run.chatId, error, seq: run.events.nextSeq() });
    return false;
  }

  fail(run: TurnRun, code: ChatErrorCode, message: string): void {
    if (run.policy.settlesChat) this.host.refusals.fail(run.chatId, code, message);
    else this.refuse(run, { code, message });
  }

  /** The chat's own turn starts: the chat is running, and what waited on a rested chat is told. */
  private startChat(run: TurnRun, state: ChatState): void {
    const { host } = this;
    const { chatId } = run;
    host.parks.disarm(chatId);

    host.turnOrigins.begin(chatId, run.req);
    state.turnSummary = null;
    run.assistantSeqBefore = lastAssistantMessage(state)?.seq ?? -1;

    host.chatState.setActivity(chatId, 'running');
    host.emitState(chatId);
  }

  /** Recorded before the SDK runs: from here a kill leaves no other trace of the turn. */
  private owe(run: TurnRun): void {
    const { host } = this;
    const { chatId, fork, localId, req } = run;
    host.recovery.turnStarted(chatId);
    host.pump.runningTurn.set(chatId, {
      message: run.prompt,
      ...(localId !== undefined ? { localId } : {}),
      ...(fork ? { fork: { throughNativeId: fork.throughNativeId } } : {}),
      ...(req.origin ? { origin: req.origin } : {}),
      ...(run.anchorSeq !== undefined ? { retryOfSeq: run.anchorSeq } : {}),
      ...(req.jobTrigger ? { jobTrigger: req.jobTrigger } : {}),
    });
    host.pump.persistPendingTurn(chatId);
  }

  start(
    run: TurnRun,
    state: ChatState,
    deliverDrawn: number | undefined,
  ): { turnIds: ReturnType<ChatContext['branches']['userTurnIds']> } | false {
    const { host } = this;
    const { req, chatId, fork, localId } = run;
    const { origin, retryOfSeq, jobTrigger, hookTrigger, goalTrigger } = req;
    if (run.policy.settlesChat) this.startChat(run, state);
    if (run.policy.durable) this.owe(run);

    // The user message goes out after every gate so live and persisted numbering agree. A turn whose runner survived a restart is still
    // the log's open turn and writes no second start.
    const onBranch = run.track ?? host.events.branchIdFor(chatId);
    const carriedTurn =
      run.req.resumes === true ||
      (localId !== undefined &&
        host.opts.durableTurns !== undefined &&
        survivingTurn(host.opts.durableTurns, chatId, localId) !== undefined)
        ? host.chatLog
            .openTurns(chatId)
            .filter((t) => t.branchId === onBranch)
            .at(-1)
        : undefined;
    const turnId = carriedTurn?.turnId ?? randomUUID();
    const session = host.branches.sessionOf(chatId, run.track);
    run.startedAt = host.now();
    run.turnId = turnId;
    if (run.policy.settlesChat) {
      host.events.forgetBranch(chatId);
      // A turn opening a track is that track's own inaugural turn: `activeBranchId`, not `branchIdFor`'s fallback, which finds the parent's.
      run.branchId = fork
        ? (host.metaStore.read(chatId)?.activeBranchId ?? `${chatId}-b0`)
        : host.events.branchIdFor(chatId);
      host.chatLog.beginTurn(chatId, turnId);
    } else {
      run.branchId = run.track;
    }
    host.turnControl.bindTurn(chatId, turnId, run.track);
    try {
      if (carriedTurn === undefined)
        run.events.record({
          k: 'turn.start',
          harness: harnessOfModel(state.model),
          model: state.model ?? null,
          ...(session ? { sessionId: session } : {}),
          origin: origin ?? 'user',
          ...(localId !== undefined ? { localId } : {}),
          ...(retryOfSeq !== undefined ? { retryOfSeq } : {}),
        });
    } catch (err) {
      if (!(err instanceof HistoryWriteError)) throw err;
      host.abandonTurnOnHistoryFailure(run, err);
      return false;
    }
    const userContent = persistedUserContent(run.prompt);
    const reattachesDrawnTurn =
      run.req.resumes === true ||
      (retryOfSeq !== undefined &&
        localId !== undefined &&
        host.opts.durableTurns !== undefined &&
        survivingTurn(host.opts.durableTurns, chatId, localId) !== undefined);
    const deliversDrawnTurn = !reattachesDrawnTurn && deliverDrawn !== undefined;
    const ownSession =
      session !== undefined && harnessOfSessionId(session) === harnessOfModel(state.model)
        ? session
        : undefined;
    const turnResumeId =
      fork?.throughNativeId === null ? undefined : (fork?.fromSessionId ?? ownSession);
    const turnIds =
      reattachesDrawnTurn || deliversDrawnTurn
        ? undefined
        : req.turnRef !== undefined
          ? { promptId: req.turnRef.id, ref: req.turnRef }
          : host.branches.userTurnIds(chatId, turnResumeId, fork !== undefined);
    if (reattachesDrawnTurn) {
      run.userMessageSeq =
        retryOfSeq ??
        (localId !== undefined ? host.chatLog.drawnSeqOf(chatId, localId) : undefined);
    } else if (deliversDrawnTurn) {
      run.userMessageSeq = deliverDrawn;
      if (localId !== undefined) host.opts.onDrawnTurnStarted?.(chatId, localId);
    } else if (userContent !== null) {
      host.chatEvents.notes(chatId, extractNotes(run.prompt), run.ctx);
      const triggerLine: SystemLine | undefined = hookTrigger
        ? {
            type: 'trigger',
            source: 'hook',
            detail: hookTrigger.hooks.map((h) => h.hookName).join(', '),
            body: userContent,
          }
        : goalTrigger
          ? {
              type: 'trigger',
              source: 'goal',
              detail: goalTrigger.reason,
              ...(goalTrigger.kind !== undefined ? { step: goalTrigger.kind } : {}),
              body: userContent,
            }
          : undefined;
      const raw: ChatMessageEvent = {
        type: 'chat.message',
        chatId,
        role: 'user',
        content: userContent,
        seq: run.events.nextSeq(),
        createdAt: host.now(),
        ...(localId !== undefined ? { localId } : {}),
        ...(retryOfSeq !== undefined ? { retryOfSeq } : {}),
        ...(jobTrigger ? { jobTrigger } : {}),
        ...(hookTrigger ? { hookTrigger } : {}),
        ...(goalTrigger ? { goalTrigger } : {}),
        ...(origin === 'machine' ? { origin } : {}),
        ...(triggerLine ? { line: triggerLine } : {}),
      };
      run.userMessageSeq = raw.seq;
      const [hydrated] = host.attachments.hydrateReplay(chatId, [raw]);
      if (turnIds) run.ref = turnIds.ref;
      try {
        run.events.emit(hydrated as ChatMessageEvent);
      } catch (err) {
        if (!(err instanceof HistoryWriteError)) throw err;
        host.abandonTurnOnHistoryFailure(run, err);
        return false;
      } finally {
        run.ref = undefined;
      }
      if (retryOfSeq === undefined) {
        // First attempt: the turn now has a bubble, so re-persist the crash marker with it or a restart draws a second one.
        run.anchorSeq = raw.seq;
        const running = host.pump.runningTurn.get(chatId);
        if (run.policy.durable && running !== undefined) {
          host.pump.runningTurn.set(chatId, { ...running, retryOfSeq: raw.seq });
          host.pump.persistPendingTurn(chatId);
        }
      }
    }
    return { turnIds };
  }

  /** No credential for the provider: said to Settings, and the refusal for the chat — never answered with an API-key fallback. */
  private signedOutRefusal(
    chatId: string,
    state: ChatState,
    reason: string,
  ): { code: ChatErrorCode; message: string } {
    const { host } = this;
    const traits = harnessTraitsForModel(state.model);
    host.events.emit({
      type: 'host.unauthenticated',
      hostId: host.opts.hostId,
      backendId: traits.backendId,
      reason,
    });
    host.logger.error(
      { chatId, reason },
      'runQuery refused: no credential for this provider (NO API-key fallback)',
    );
    return {
      code: requireKnown(
        ChatErrorCode,
        providerDescriptor(harnessOfModel(state.model)).loginRequiredCode,
        'The error code',
      ),
      message: traits.signedOutMessage(host.opts.hostId, reason),
    };
  }

  /**
   * Say in the chat that this turn runs on a different account because the
   * last one ran out (spec/10 § Backend credentials). Emitted as a system line,
   * so it is logged and replayed like every other message.
   */
  private sayAccountSwitch(
    chatId: string,
    model: string | undefined,
    fromId: string,
    toId: string,
  ): void {
    const { host } = this;
    const reason = host.opts.accountService.spent(model, fromId);
    if (!reason?.spent) return;
    // Both accounts spent (a shared pool, or a rotation walking a spent host):
    // nothing has credit to move to, so "switched" would be a false claim that
    // flips back and forth every turn. The turn fails with its own limit message.
    if (host.opts.accountService.spent(model, toId)?.spent) return;
    const from = host.opts.accountService.label(model, fromId) ?? fromId;
    const to = host.opts.accountService.label(model, toId) ?? toId;
    host.chatEvents.emit({
      type: 'chat.message',
      chatId,
      role: 'system',
      content: `Switched from ${from} to ${to} — ${from} is out of credit`,
      seq: host.chatEvents.nextSeq(chatId),
      line: {
        type: 'account_switch',
        from,
        to,
        ...(reason.until !== undefined ? { until: reason.until } : {}),
      },
      accountSwitch: { from, to, ...(reason.until !== undefined ? { until: reason.until } : {}) },
    });
    host.emitState(chatId);
  }
}
