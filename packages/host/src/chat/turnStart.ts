import { randomUUID } from 'node:crypto';
import type { ChatMessageEvent, HarnessId } from '@patch/wire';
import { HistoryWriteError, type ChatLog } from '../chatLog.js';
import { lastAssistantMessage, type ChatState } from '../chatState.js';
import { survivingTurn, type DurableTurnConfig } from '../durableTurn.js';
import { persistedUserContent } from '../history.js';
import { harnessOfSessionId } from '../harnesses.js';
import { extractNotes } from '../notes.js';
import type { OwedTurns } from '../owedTurn.js';
import type { PendingTurn } from '../restartResume.js';
import type { TurnControl } from '../turnControl.js';
import type { ChatAttachments } from '../chatAttachments.js';
import type { BranchGraph } from './branchGraph.js';
import type { GoalRunner } from './goalRunner.js';
import type { ChatHostCore } from './hostCore.js';
import type { ParkRegistry } from './park.js';
import type { ChatSnooze } from './snooze.js';
import type { TurnOrigins } from './turnRequest.js';
import type { TurnRun } from './turnRun.js';

export interface TurnStartHost extends ChatHostCore {
  readonly durableTurns: DurableTurnConfig | undefined;
  readonly chatLog: ChatLog;
  readonly runningTurn: Map<string, PendingTurn>;
  readonly parks: Pick<ParkRegistry, 'disarm'>;
  readonly turnOrigins: Pick<TurnOrigins, 'begin'>;
  readonly owed: Pick<OwedTurns, 'clearInterrupted' | 'turnStarted'>;
  readonly goals: Pick<GoalRunner, 'turnStarted'>;
  readonly snooze: Pick<ChatSnooze, 'resumeAfterAnswer'>;
  readonly turnControl: Pick<TurnControl<TurnRun>, 'bindTurn'>;
  readonly branches: Pick<BranchGraph, 'userTurnIds'>;
  readonly attachments: Pick<ChatAttachments, 'hydrateReplay'>;
  onDrawnTurnStarted: ((chatId: string, localId: string) => void) | undefined;
  harnessOf(chatId: string): HarnessId;
  persistPendingTurn(chatId: string): void;
  emitNotes: (chatId: string, notes: ReturnType<typeof extractNotes>, ctx: TurnRun['ctx']) => void;
  abandonTurnOnHistoryFailure(run: TurnRun, err: HistoryWriteError): void;
}

/**
 * The chat goes to running and the turn is recorded as started: the crash marker, the log's turn,
 * and the user's own message at its canonical seq. A history write that fails here ends the turn.
 */
export class TurnStart {
  constructor(private readonly host: TurnStartHost) {}

  start(
    run: TurnRun,
    state: ChatState,
    deliverDrawn: number | undefined,
  ): { turnIds: ReturnType<BranchGraph['userTurnIds']> } | false {
    const { host } = this;
    const { req, chatId, fork, localId } = run;
    const { origin, retryOfSeq, jobTrigger, hookTrigger, goalTrigger } = req;
    // A new turn means the chat is back in play: no double retry.
    host.parks.disarm(chatId);

    // Left standing when the turn settles: the server acts on the running → idle edge and needs the turn that just ended (spec/09).
    host.turnOrigins.begin(chatId, req);
    // The closing text describes one settled turn: clear the previous turn's.
    state.turnSummary = null;
    // A silent turn leaves the previous reply at the end of the rolling window looking fresh.
    run.assistantSeqBefore = lastAssistantMessage(state)?.seq ?? -1;

    host.owed.clearInterrupted(chatId);
    host.chatState.setActivity(chatId, 'running');
    host.goals.turnStarted(chatId);
    host.emitState(chatId);
    host.snooze.resumeAfterAnswer(chatId);

    // Recorded before the SDK runs: from here the turn can be killed with no other trace, and this survives only a host that never finished it.
    host.owed.turnStarted(chatId);
    host.runningTurn.set(chatId, {
      message: run.prompt,
      ...(localId !== undefined ? { localId } : {}),
      ...(fork ? { fork: { throughNativeId: fork.throughNativeId } } : {}),
      // A restart re-sends it as what it was.
      ...(origin ? { origin } : {}),
      // An attempt that dies here is still an attempt at the original turn (spec/12).
      ...(run.anchorSeq !== undefined ? { retryOfSeq: run.anchorSeq } : {}),
      ...(jobTrigger ? { jobTrigger } : {}),
    });
    host.persistPendingTurn(chatId);

    // The user turn is a `chat.message` at its own canonical seq, emitted after every preflight gate: live and persisted numbering would
    // otherwise drift, and a reconnecting surface (`fromSeq` is exclusive, spec/12) is handed a reply it already rendered. A turn whose runner
    // survived a restart is still the log's open turn and writes no second start.
    const carriedTurn =
      localId !== undefined &&
      host.durableTurns !== undefined &&
      survivingTurn(host.durableTurns, chatId, localId) !== undefined
        ? host.chatLog.openTurns(chatId).at(-1)
        : undefined;
    const turnId = carriedTurn?.turnId ?? randomUUID();
    run.startedAt = host.now();
    host.events.forgetBranch(chatId);
    // A turn opening a new track (fork/side thread) is that track's OWN inaugural turn: it belongs to
    // `activeBranchId`, never to `branchIdFor`'s session-matching fallback, which finds the PARENT's.
    run.branchId =
      req.track?.branchId ??
      (fork
        ? (host.metaStore.read(chatId)?.activeBranchId ?? `${chatId}-b0`)
        : host.events.branchIdFor(chatId));
    host.chatLog.beginTurn(chatId, turnId);
    host.turnControl.bindTurn(chatId, turnId);
    try {
      if (carriedTurn === undefined)
        run.events.record({
          k: 'turn.start',
          harness: host.harnessOf(chatId),
          model: state.model ?? null,
          ...(state.sessionId ? { sessionId: state.sessionId } : {}),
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
    // A retried provider switch delivers the message already in the log (spec/04 § Handoff budget); a reattached turn already has its bubble (spec/02).
    const reattachesDrawnTurn =
      retryOfSeq !== undefined &&
      localId !== undefined &&
      host.durableTurns !== undefined &&
      survivingTurn(host.durableTurns, chatId, localId) !== undefined;
    // Already drawn, never received: delivered now, recorded once.
    const deliversDrawnTurn = !reattachesDrawnTurn && deliverDrawn !== undefined;
    // A fork resumes the session its kept entry was written in; otherwise the chat's own, unless another provider made it.
    const ownSession =
      state.sessionId !== undefined &&
      harnessOfSessionId(state.sessionId) === host.harnessOf(chatId)
        ? state.sessionId
        : undefined;
    const turnResumeId =
      fork?.throughNativeId === null ? undefined : (fork?.fromSessionId ?? ownSession);
    const turnIds =
      reattachesDrawnTurn || deliversDrawnTurn
        ? undefined
        : host.branches.userTurnIds(chatId, turnResumeId, fork !== undefined);
    if (reattachesDrawnTurn) {
      run.userMessageSeq = retryOfSeq;
    } else if (deliversDrawnTurn) {
      run.userMessageSeq = deliverDrawn;
      if (localId !== undefined) host.onDrawnTurnStarted?.(chatId, localId);
    } else if (userContent !== null) {
      host.emitNotes(chatId, extractNotes(run.prompt), run.ctx);
      const raw: ChatMessageEvent = {
        type: 'chat.message',
        chatId,
        role: 'user',
        content: userContent,
        seq: run.events.nextSeq(),
        createdAt: host.now(),
        // Echoed so the surface reconciles its optimistic bubble.
        ...(localId !== undefined ? { localId } : {}),
        // A re-send names the bubble it belongs to (spec/12).
        ...(retryOfSeq !== undefined ? { retryOfSeq } : {}),
        ...(jobTrigger ? { jobTrigger } : {}),
        ...(hookTrigger ? { hookTrigger } : {}),
        ...(goalTrigger ? { goalTrigger } : {}),
        // Never 'user', which is the default (spec/09 § Whose turn it was).
        ...(origin === 'machine' ? { origin } : {}),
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
        const running = host.runningTurn.get(chatId);
        if (running !== undefined) {
          host.runningTurn.set(chatId, { ...running, retryOfSeq: raw.seq });
          host.persistPendingTurn(chatId);
        }
      }
    }
    return { turnIds };
  }
}
