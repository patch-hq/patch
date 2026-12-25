import { accountKey } from './accountRoute.js';
import { triggerRecord } from './triggerRecord.js';
import { randomUUID } from 'node:crypto';
import {
  ChatErrorCode,
  providerDescriptor,
  requireKnown,
  unmarked,
  type ChatMessageEvent,
} from '@patch/wire';
import { HistoryWriteError } from '../chatLog.js';
import { lastAssistantMessage, type ChatState } from '../chatState.js';
import { survivingTurn } from '../durableTurn.js';
import { harnessOfModel, harnessOfSessionId, harnessTraitsForModel } from '../harnesses.js';
import { recordedUserContent } from '../history.js';
import type { OAuthCheckResult } from '../hostOptions.js';
import { extractNotes, noteFor } from '../notes.js';
import { chatDirOf } from '../meta.js';
import type { ChatContext, ChatPart } from './context.js';
import { makePreviewSnippet } from './prompt.js';
import type { TurnRun } from './turnRun.js';
import type { RunRequest } from '../availability/index.js';
import { CredentialUnanswered } from '../credentialBroker.js';
import { TurnRefused } from './runner/outcome.js';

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
  | 'snooze'
  | 'specialThread'
  | 'startup'
  | 'turnControl'
  | 'turnOrigins'
  | 'sessionProbe'
  | 'titles'
  | 'chatEvents'
  | 'abandonTurnOnHistoryFailure'
  | 'availability',
  | 'hostId'
  | 'accountService'
  | 'durableTurns'
  | 'sdkBackendKind'
  | 'userEnv'
  | 'openChatsRoster'
  | 'onDrawnTurnStarted'
>;

type TurnIds = ReturnType<ChatContext['branches']['userTurnIds']>;

/** What a chat's agent process is started with. */
export interface ProcessCleared {
  state: ChatState;
  oauth: Extract<OAuthCheckResult, { ok: true }>;
}

/** What starting a chat's agent process needs, and what a session's turn does as it begins. */
export class Preflight {
  constructor(private readonly host: PreflightHost) {}

  /**
   * What a branch's agent process is started with once Q1 has chosen its account: the credential (spec/10-auth.md: none
   * is a refusal, never an API-key fallback), and where the turn ran, kept for the chat's status and for what finds out later.
   */
  async clearStart(
    req: RunRequest,
    accountId: string | undefined,
    /** The id of a surviving runner this process takes over, which keeps the account it ran on. */
    survivorId?: string,
  ): Promise<ProcessCleared> {
    const { host } = this;
    const { chatId, track } = req;
    const state = host.chatState.get(chatId);
    if (!state) throw new Error(`clearStart: unknown chatId ${chatId}`);
    const envProblem = host.opts.userEnv?.refusal();
    if (envProblem !== undefined) throw new TurnRefused('sdk_error', envProblem);
    const oauth = await host.availability.credentialFor(req, accountId);
    if (!oauth.ok) {
      if (oauth.unanswered) throw new CredentialUnanswered(oauth.reason);
      const refusal =
        oauth.code !== undefined
          ? { code: oauth.code, message: oauth.reason }
          : this.signedOutRefusal(chatId, state, oauth.reason);
      throw new TurnRefused(refusal.code, refusal.message);
    }
    if (track !== undefined) {
      host.accounts.setRanOn(accountKey(chatId, track), oauth.accountId);
    } else {
      const previous = host.accounts.ranOn.get(chatId);
      const carriedOn =
        survivorId !== undefined && host.opts.durableTurns
          ? survivingTurn(host.opts.durableTurns, chatId, survivorId)?.accountId
          : undefined;
      host.accounts.setRanOn(chatId, carriedOn ?? oauth.accountId);
      if (
        carriedOn === undefined &&
        previous !== undefined &&
        oauth.accountId !== undefined &&
        previous !== oauth.accountId
      ) {
        this.sayAccountSwitch(chatId, state.model, previous, oauth.accountId);
      }
    }
    return { state, oauth };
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
      const snippet = makePreviewSnippet(unmarked(run.prompt, run.req.job?.mark));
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

    host.titles.nameChat(chatId, { userMessage: unmarked(run.prompt, run.req.job?.mark) });
  }

  /** What the Manager's message is read after: its prompt, and on a fresh session every open chat. A roster that cannot be read fails the turn. */
  async managerPrefix(chatId: string, state: ChatState): Promise<string> {
    const { host } = this;
    const before = host.specialThread.beforeTurn(chatId);
    if (state.sessionId || !host.opts.openChatsRoster) return before;
    return openChatsNote(await host.opts.openChatsRoster()) + before;
  }

  /**
   * A fork cut off before it ran leaves an active track nothing can land on: the track being resumed is
   * made the active one again, or every later message is refused. Says whether it did.
   */
  reactivateUnrunTrack(chatId: string): boolean {
    const { host } = this;
    const meta = host.metaStore.read(chatId);
    const activeBranch = meta?.activeBranchId;
    const sessionOf = (id: string) => meta?.branches.find((b) => b.branchId === id);
    // The track being resumed is the fork's parent: the fork has no session of its own yet.
    const writingTo = meta?.branches.find((b) => b.branchId === activeBranch)?.parentBranchId;
    if (
      activeBranch === undefined ||
      writingTo === undefined ||
      writingTo === null ||
      !sessionOf(activeBranch) ||
      sessionOf(activeBranch)?.sessionId ||
      // The root's record may never have noted its session; the chat's own session is the one being resumed.
      !(sessionOf(writingTo)?.sessionId ?? host.chatState.get(chatId)?.sessionId)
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
  retireOrphanedSession(chatId: string, state: ChatState): void {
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

  /** The chat's own turn starts: the chat is running, and what waited on a rested chat is told. */
  private startChat(run: TurnRun, state: ChatState): void {
    const { host } = this;
    const { chatId } = run;
    host.turnOrigins.begin(chatId, run.req);
    state.turnSummary = null;
    run.assistantSeqBefore = lastAssistantMessage(state)?.seq ?? -1;

    // The chat is running because its session is (`StateEventBuilder.aggregateActivity`); starting clears the last error.
    host.chatState.setActivity(chatId, 'idle');
    host.emitState(chatId);
  }

  start(
    run: TurnRun,
    state: ChatState,
    deliverDrawn: number | undefined,
  ): { turnIds: ReturnType<ChatContext['branches']['userTurnIds']> } | false {
    const { host } = this;
    const { req, chatId, fork, localId } = run;
    const { origin, retryOfSeq } = req;
    if (run.policy.settlesChat) this.startChat(run, state);

    // The user message goes out after every gate so live and persisted numbering agree. A turn whose runner survived a restart is still
    // the log's open turn and writes no second start.
    const onBranch = run.branchId ?? host.events.branchIdFor(chatId);
    const carriedTurn =
      run.req.resumes === true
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
      run.branchId ??= host.events.branchIdFor(chatId);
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
    const userContent = recordedUserContent(run.prompt, run.req.job);
    const reattachesDrawnTurn = run.req.resumes === true;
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
      // The bubble is that one still, so a turn that fails again and waits again goes round on it, not on a new one.
      run.anchorSeq = deliverDrawn;
      if (localId !== undefined) host.opts.onDrawnTurnStarted?.(chatId, localId);
    } else if (userContent !== null && userContent.trim() !== '') {
      // An empty message is never drawn: a turn the agent opened itself has no words of anyone's to show.
      if (turnIds) run.ref = turnIds.ref;
      try {
        this.drawBubble(run, userContent);
      } catch (err) {
        if (!(err instanceof HistoryWriteError)) throw err;
        host.abandonTurnOnHistoryFailure(run, err);
        return false;
      } finally {
        run.ref = undefined;
      }
    }
    return { turnIds };
  }

  /** The message is on the record as the person's bubble, with its notes: `run` knows where it is and what it is. */
  private drawBubble(run: TurnRun, userContent: string): void {
    const { host } = this;
    const { req, chatId, localId } = run;
    const { retryOfSeq } = req;
    host.chatEvents.notes(chatId, extractNotes(run.prompt), run.ctx);
    const raw: ChatMessageEvent = {
      type: 'chat.message',
      chatId,
      role: 'user',
      content: userContent,
      seq: run.events.nextSeq(),
      createdAt: host.now(),
      ...(localId !== undefined ? { localId } : {}),
      ...(retryOfSeq !== undefined ? { retryOfSeq } : {}),
      ...triggerRecord(req, userContent),
    };
    run.userMessageSeq = raw.seq;
    const [hydrated] = host.attachments.hydrateReplay(chatId, [raw]);
    run.events.emit(hydrated as ChatMessageEvent);
    if (retryOfSeq === undefined) run.anchorSeq = raw.seq;
  }

  /**
   * A message whose turn waits before it starts is still something the person said: it is drawn now, and
   * the turn that later starts delivers that bubble rather than drawing another. The seq it took, if drawn.
   */
  drawWaiting(run: TurnRun): number | undefined {
    const content = recordedUserContent(run.prompt, run.req.job);
    if (content === null || content.trim() === '') return undefined;
    run.branchId ??= run.track ?? this.host.events.branchIdFor(run.chatId);
    this.drawBubble(run, content);
    return run.userMessageSeq;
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
    const reason = host.opts.accountService.spent(fromId);
    if (!reason?.spent) return;
    // Both accounts spent (a shared pool, or a rotation walking a spent host):
    // nothing has credit to move to, so "switched" would be a false claim that
    // flips back and forth every turn. The turn fails with its own limit message.
    if (host.opts.accountService.spent(toId)?.spent) return;
    const from = host.opts.accountService.label(fromId) ?? fromId;
    const to = host.opts.accountService.label(toId) ?? toId;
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
