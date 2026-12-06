import { existsSync, statSync } from 'node:fs';
import {
  ChatErrorCode,
  SPECIAL_THREAD_IDS,
  providerDescriptor,
  retiredModelNotice,
} from '@patch/wire';
import { harnessOfModel, harnessTraitsForModel } from '../harnesses.js';
import type { ChatState } from '../chatState.js';
import { survivingTurn, type DurableTurnConfig } from '../durableTurn.js';
import { checkChatFolderAccess } from '../folderAccess.js';
import type { HostOptions, OAuthCheckResult } from '../hostOptions.js';
import { noteBlock } from '../notes.js';
import type { OwedTurns } from '../owedTurn.js';
import type { SessionProbe } from '../history.js';
import type { SleepWatch } from '../sleepWatch.js';
import type { TurnControl } from '../turnControl.js';
import type { AccountRoute } from './accountRoute.js';
import type { Admission } from './admission.js';
import type { BranchGraph } from './branchGraph.js';
import type { Delegates } from './delegates.js';
import type { ChatHostCore } from './hostCore.js';
import { makePreviewSnippet } from './prompt.js';
import type { TurnRefusals } from './refusals.js';
import type { SpecialThread } from './specialThread.js';
import type { TurnRun } from './turnRun.js';

export interface PreflightHost extends ChatHostCore {
  readonly hostId: string;
  readonly durableTurns: DurableTurnConfig | undefined;
  readonly sdkBackendKind: HostOptions['sdkBackendKind'];
  readonly sleepWatch: HostOptions['sleepWatch'];
  readonly openChatsRoster: HostOptions['openChatsRoster'];
  readonly hydratedFromDisk: ReadonlySet<string>;
  readonly sessionProbe: SessionProbe;
  readonly resolveOAuth: NonNullable<HostOptions['resolveOAuth']>;
  readonly owed: Pick<OwedTurns, 'takeDrawn'>;
  readonly turnControl: Pick<TurnControl<TurnRun>, 'isRunning' | 'begin' | 'abandon'>;
  readonly delegates: Pick<Delegates, 'rearm' | 'onTurnStarting'>;
  readonly refusals: Pick<TurnRefusals, 'refuse' | 'fail' | 'idle'>;
  readonly specialThread: Pick<SpecialThread, 'beforeTurn' | 'retireSession'>;
  readonly accounts: Pick<AccountRoute, 'ranOn' | 'runsOnAnyAccount' | 'setRanOn'>;
  readonly branches: Pick<BranchGraph, 'emit'>;
  readonly admission: Pick<Admission, 'forkWaiting'>;
  chatDirFor(chatId: string): string;
  holdUntilFullyAwake(chatId: string, watch: SleepWatch, signal: AbortSignal): Promise<void>;
  sayAccountSwitch(chatId: string, model: string | undefined, fromId: string, toId: string): void;
  maybeGenerateTitle(chatId: string, prompt: string): void;
}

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
    const { chatId, fork, localId } = run;
    const deliverDrawn = host.owed.takeDrawn(chatId, localId);
    run.anchorSeq = deliverDrawn ?? run.req.retryOfSeq;
    /* v8 ignore next 3 -- defensive invariant only: every path into runQuery (runTurnsFrom / drainQueue) is serialized behind the synchronous `pumping` add/check with no `await` in between, so a second runQuery for the same chatId can never observe an existing aborter. Unreachable via the public API. */
    if (host.turnControl.isRunning(chatId)) {
      throw new Error(`runQuery: chat ${chatId} is already running`);
    }
    const state = host.chatState.get(chatId);
    if (!state) throw new Error(`runQuery: unknown chatId ${chatId}`);
    // A settled child that runs again is running again, whatever restarted it.
    host.delegates.rearm(chatId);

    // A chat on Patch's retired local-model loop keeps its history but cannot
    // continue (spec/02 § Provider adapters): say so, never run it elsewhere.
    const retired = retiredModelNotice(state.model);
    if (retired) {
      return host.refusals.refuse(
        chatId,
        { code: 'model_retired', message: retired.message },
        false,
      );
    }
    host.delegates.onTurnStarting(chatId);

    // The first user message's one-line snippet is the chat's durable `preview`: it labels
    // otherwise-unnamed sidebar rows (archived ones carry no live timeline). Captured once.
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

    // Fire-and-forget and before the turn runs, so a long first turn never delays the title.
    host.maybeGenerateTitle(chatId, run.prompt);

    // The Manager's session carries a bounded window; past it a fresh one starts, with the recent conversation as a note (spec/06).
    if (chatId === SPECIAL_THREAD_IDS.manager && !fork) {
      run.prompt = host.specialThread.beforeTurn(chatId) + run.prompt;
      // A fresh Manager session knows every open chat; a roster that cannot be read fails the turn.
      if (!state.sessionId && host.openChatsRoster) {
        run.prompt = noteBlock('Open chats', await host.openChatsRoster()) + run.prompt;
      }
    }

    // A chat restored from disk resumes; one created live this process is on its first turn.
    const isResume = host.hydratedFromDisk.has(chatId);

    // A chat hydrated after its folder was deleted must not hand the SDK a bad cwd (spec/04 ## Resume).
    if (!existsSync(state.folder) || !statSync(state.folder).isDirectory()) {
      host.refusals.fail(chatId, 'folder_missing', `chat folder no longer exists: ${state.folder}`);
      return false;
    }

    // A turn cut off before its fork ran would write to an inactive track; a queued fork is the one legitimate difference.
    if (fork) host.admission.forkWaiting.delete(chatId);
    if (!fork) {
      const activeBranch = host.metaStore.read(chatId)?.activeBranchId;
      const writingTo = host.events.branchIdFor(chatId);
      const forkQueued = host.admission.forkWaiting.has(chatId);
      const meta = host.metaStore.read(chatId);
      const activeEntry = meta?.branches?.find((b) => b.branchId === activeBranch);
      const writingEntry = meta?.branches?.find((b) => b.branchId === writingTo);
      // A fork cut off before it ran leaves an active track nothing can land on: abandon it, or every later message is refused.
      const phantom =
        activeEntry !== undefined &&
        (activeEntry.sessionId === undefined || activeEntry.sessionId.length === 0) &&
        writingEntry?.sessionId !== undefined &&
        writingEntry.sessionId.length > 0;
      if (activeBranch !== undefined && activeBranch !== writingTo && !forkQueued && phantom) {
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
      } else if (activeBranch !== undefined && activeBranch !== writingTo && !forkQueued) {
        host.refusals.fail(
          chatId,
          'sdk_error',
          `history would be written to track ${writingTo} but the chat's active track is ${activeBranch}; refusing to write to an inactive track`,
        );
        return false;
      }
    }

    // The real SDK's `query({ resume })` hangs on a resume id with no transcript: start fresh instead (spec/04 ## Resume).
    if (
      isResume &&
      host.sdkBackendKind === 'real' &&
      typeof state.sessionId === 'string' &&
      state.sessionId.length > 0 &&
      !host.sessionProbe.hasSession({
        folder: state.folder,
        sessionId: state.sessionId,
        chatDir: host.chatDirFor(chatId),
      })
    ) {
      host.logger.warn(
        { chatId, orphanedSessionId: state.sessionId, folder: state.folder },
        'resume session id has no transcript on disk (mock-origin or pruned); ' +
          'the session is gone, so this turn starts a fresh one',
      );
      host.specialThread.retireSession(chatId, { why: 'its session is no longer on this host' });
    }

    // Held before the first await, so a stop issued before the SDK call still finds the turn.
    host.turnControl.begin(chatId, run.abort, run.track, run);
    run.starting = true;
    // Past `begin` the chat is held: every refusal gives it back before it says why.
    const refuseHeld = (refuse: () => false): false => {
      host.turnControl.abandon(chatId);
      return refuse();
    };

    // macOS holds the first read of ~/Documents, ~/Desktop and ~/Downloads until the user answers a privacy prompt: say so now.
    const folderAdvice =
      process.platform === 'darwin' ? await checkChatFolderAccess(state.folder) : null;
    if (folderAdvice !== null && !run.abort.signal.aborted) {
      return refuseHeld(() => {
        host.refusals.fail(chatId, 'sdk_error', folderAdvice);
        return false;
      });
    }

    // A dark wake would kill the turn when the host sleeps again: wait before reading the credential.
    if (host.sleepWatch?.isFullyAwake() === false) {
      await host.holdUntilFullyAwake(chatId, host.sleepWatch, run.abort.signal);
    }

    // OAuth gate (spec/10-auth.md): refresh the credential before the query. None is a refusal, never an API-key fallback,
    // and the chat stays idle, not errored.
    const credential = await host.resolveOAuth(state.model, {
      chatId,
      ...(state.preferredAccountId !== undefined
        ? { preferredAccountId: state.preferredAccountId }
        : {}),
      // The key the live session sits on: moving off it throws the session away.
      ...(state.sessionId !== undefined && state.sessionAccountId !== undefined
        ? { sessionAccountId: state.sessionAccountId }
        : {}),
      ...(host.accounts.runsOnAnyAccount(chatId) ? { anyAccount: true } : {}),
    });
    // An account at a cap Patch enforces starts no turn; it meets the limit below as if the provider had refused it.
    const refusedAtLimit =
      !credential.ok && credential.limit !== undefined
        ? { ...credential.limit, reason: credential.reason }
        : undefined;
    const oauth: OAuthCheckResult =
      refusedAtLimit !== undefined
        ? { ok: true, accessToken: '', accountId: refusedAtLimit.accountId }
        : credential;
    // The key this turn spends, so a failure can name it. Never persisted.
    if (oauth.ok) {
      const previous = host.accounts.ranOn.get(chatId);
      // A reattached turn still runs on the account it started on.
      const carriedOn =
        localId !== undefined && host.durableTurns
          ? survivingTurn(host.durableTurns, chatId, localId)?.accountId
          : undefined;
      host.accounts.setRanOn(chatId, carriedOn ?? oauth.accountId);
      if (
        carriedOn === undefined &&
        refusedAtLimit === undefined &&
        previous !== undefined &&
        oauth.accountId !== undefined &&
        previous !== oauth.accountId
      ) {
        host.sayAccountSwitch(chatId, state.model, previous, oauth.accountId);
      }
    }
    // A stop during OAuth resolution is a clean user stop, not an auth failure.
    if (run.abort.signal.aborted) return refuseHeld(() => host.refusals.idle(chatId));
    if (!oauth.ok && oauth.code !== undefined) {
      const { code, reason } = oauth;
      // Not a sign-in problem: said in the chat in the refusal's words.
      return refuseHeld(() => {
        host.logger.warn({ chatId, reason }, 'runQuery refused');
        return host.refusals.refuse(chatId, { code, message: reason });
      });
    }
    if (!oauth.ok) {
      const { reason } = oauth;
      return refuseHeld(() => this.signedOut(run, state, reason));
    }
    // A session resumes across accounts (spec/10 § Limits); only the prompt cache is the old account's.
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

  /** No credential for the provider: said to Settings and in the chat, never answered with an API-key fallback. */
  private signedOut(run: TurnRun, state: ChatState, reason: string): false {
    const { host } = this;
    const { chatId } = run;
    const traits = harnessTraitsForModel(state.model);
    host.events.emit({
      type: 'host.unauthenticated',
      hostId: host.hostId,
      backendId: traits.backendId,
      reason,
    });
    host.logger.error(
      { chatId, reason },
      'runQuery refused: no credential for this provider (NO API-key fallback)',
    );
    return host.refusals.refuse(chatId, {
      code: ChatErrorCode.parse(providerDescriptor(harnessOfModel(state.model)).loginRequiredCode),
      message: traits.signedOutMessage(host.hostId, reason),
    });
  }
}
