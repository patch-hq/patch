import type {
  ChatErrorCode,
  ChatErrorEvent,
  LimitBehaviour,
  LimitNext,
  ProviderError,
  TurnLimit,
} from '@patch/wire';
import { isAccountExhausted, parseLimitResetsAt } from '../accountFailover.js';
import { classifyFailure, isSessionAbort } from '../errorClass.js';
import { describeTurnFailure } from '../failureCopy.js';
import {
  harnessTraitsForModel,
  type CredentialRejection,
  type HarnessTraits,
} from '../harnesses.js';
import { limitFailureMessage, statedLimitOf } from '../limitFailure.js';
import { PermissionModeDowngradedError, TurnFailedError, type LimitFacts } from '../sdkBackend.js';
import { HistoryWriteError } from '../chatLog.js';
import type { ChatLastError } from '../chatState.js';
import type { ChatPart } from './context.js';
import { turnKey } from '../turnControl.js';
import type { TurnRun } from './turnRun.js';
import { runnerAcknowledged } from '../providerAck.js';
import { TurnStoppedError } from '../turnStopped.js';
import { providerErrorOf, type TurnError } from '../providerError.js';

/** A credit wait longer than this, or with no known end, is reported as an error row. */
const LONG_CREDIT_WAIT_MS = 24 * 60 * 60 * 1000;

/** The facts about a turn's failure that decide what happens next; nothing here changes state. */
export interface FailureFacts {
  errMsg: string;
  traits: HarnessTraits;
  historyFailure: Error | undefined;
  /** The host ended the turn on purpose (a stop, a promote). */
  stopStated: boolean;
  /** The host slept under the turn. */
  sleptThrough: () => boolean;
  limit: LimitFacts | undefined;
  now: number;
  limitBehaviour: LimitBehaviour;
  /** No account this host holds has credit; asked before any failover walk can change the answer. */
  hostOutOfCredit: boolean;
  accountOutOfCredit: boolean;
  failover: {
    failed: string | undefined;
    tried: ReadonlySet<string>;
    next: (failed: string | undefined) => string | undefined;
  };
  /** The reset instants the host knows of for this chat: per scope, and the account's own window. */
  knownResets: Array<number | undefined>;
  credentialRejected: boolean;
}

export type FailureAction =
  | { kind: 'history'; failure: Error }
  | { kind: 'stopped' }
  | { kind: 'turnStopped' }
  | { kind: 'cutOff' }
  | { kind: 'failover'; failed: string | undefined; next: string }
  | {
      kind: 'limitPark';
      next: LimitNext;
      resumeAt: number | undefined;
      statedResetsAt: number | undefined;
    }
  | { kind: 'credentialRejected' }
  | { kind: 'modeDowngraded'; err: PermissionModeDowngradedError }
  | { kind: 'sessionAbort' }
  | {
      kind: 'fail';
      sessionInvalid: boolean;
      blockedOnCredit: boolean;
      hostOutOfCredit: boolean;
      retry: 'park' | 'ladder' | 'permanent' | 'none';
    };

/** What to do about a failure, and the accounts the failover walk has now tried. */
export interface FailurePlan {
  action: FailureAction;
  tried?: ReadonlySet<string>;
}

/** Classify a turn's failure. Every decision the provider's types and the host's facts allow is made here. */
export function decideFailure(err: unknown, f: FailureFacts): FailurePlan {
  if (f.historyFailure) return { action: { kind: 'history', failure: f.historyFailure } };
  if (f.stopStated) return { action: { kind: 'stopped' } };
  if (err instanceof TurnStoppedError) return { action: { kind: 'turnStopped' } };
  if (f.sleptThrough()) return { action: { kind: 'cutOff' } };
  const { limit, errMsg, traits } = f;
  const retrySafe = traits.turnRetrySafe(err);
  let hostOutOfCredit = f.hostOutOfCredit;
  let tried: Set<string> | undefined;
  // A turn pauses only when no account it may use has credit (spec/10 § Limits).
  if (retrySafe && f.accountOutOfCredit) {
    const { failed } = f.failover;
    const next = f.failover.next(failed);
    tried = new Set(f.failover.tried);
    if (failed !== undefined) tried.add(failed);
    if (next !== undefined && next !== failed && !tried.has(next)) {
      // `next` counts as tried from here: a host that keeps handing out the spent key while its
      // rotation keeps naming another would otherwise re-run this turn for ever.
      tried.add(next);
      return { action: { kind: 'failover', failed, next }, tried };
    }
    // Nowhere left to go: this IS a host with no credit.
    hostOutOfCredit = true;
  }
  const stated = statedLimitOf(limit, errMsg);
  if (retrySafe && stated !== undefined) {
    // The SOONEST window, so a 5-hour session limit is not deferred to the 7-day week's reset.
    const statedReset = limit?.resetsAt ?? parseLimitResetsAt(errMsg, f.now);
    const candidates = [...f.knownResets, statedReset].filter(
      (t): t is number => t !== undefined && t > f.now,
    );
    const soonest = candidates.length > 0 ? Math.min(...candidates) : undefined;
    // No stated reset: the account is out, not limited until a time. Out of credit stops and asks
    // (decision 25), with no timer and no guessed minute (spec/10 § Limits).
    const [next, resumeAt]: [LimitNext, number | undefined] =
      soonest === undefined
        ? ['ask', undefined]
        : f.limitBehaviour === 'switch_provider'
          ? ['switch_provider', undefined]
          : [f.limitBehaviour, soonest];
    return {
      action: { kind: 'limitPark', next, resumeAt, statedResetsAt: soonest },
      ...(tried ? { tried } : {}),
    };
  }
  const withTried = (action: FailureAction): FailurePlan => ({
    action,
    ...(tried ? { tried } : {}),
  });
  if (f.credentialRejected) return withTried({ kind: 'credentialRejected' });
  if (err instanceof PermissionModeDowngradedError)
    return withTried({ kind: 'modeDowngraded', err });
  if (isSessionAbort(err, errMsg)) return withTried({ kind: 'sessionAbort' });
  const sessionInvalid = traits.sessionLost(err);
  const blockedOnCredit = stated !== undefined || hostOutOfCredit || limit?.resetsAt !== undefined;
  const kind = classifyFailure(errMsg).kind;
  const retry = blockedOnCredit
    ? 'park'
    : sessionInvalid
      ? 'none'
      : kind === 'transient'
        ? 'ladder'
        : 'permanent';
  return withTried({ kind: 'fail', sessionInvalid, blockedOnCredit, hostOutOfCredit, retry });
}

export type FailureHost = ChatPart<
  | 'recovery'
  | 'accounts'
  | 'parks'
  | 'turnControl'
  | 'sideTurns'
  | 'startup'
  | 'specialThread'
  | 'snooze'
  | 'reportHistoryFailure',
  'hostId' | 'accountService' | 'sleepWatch' | 'durableTurns'
>;

type LastError = ChatLastError;

export interface FailureOutcome {
  turnError: TurnError | undefined;
  naturalEnd?: 'cut-off';
}

/** Turns a turn's failure into what the chat shows, what it owes, and what retries it. */
export class FailureHandler {
  constructor(private readonly host: FailureHost) {}

  /** Whether the provider took this turn's message, read from the records the turn produced. */
  private taken(chatId: string, turn: TurnRun): boolean {
    const { durableTurns } = this.host.opts;
    return (
      turn.acknowledged ||
      (turn.policy.durable &&
        durableTurns !== undefined &&
        runnerAcknowledged(durableTurns, chatId, turn.localId, this.host.logger))
    );
  }

  /** The provider's own way of refusing the credential, when `message` is it. */
  credentialRejection(chatId: string, message: string): CredentialRejection | undefined {
    const traits = harnessTraitsForModel(this.host.chatState.get(chatId)?.model);
    return traits.credentialRejection?.matches(message) ? traits.credentialRejection : undefined;
  }

  /** Told to Settings and said in the chat; never answered with an API-key fallback. */
  reportCredentialRejection(chatId: string, rawMessage: string, causeSeq?: number): void {
    const { host } = this;
    const traits = harnessTraitsForModel(host.chatState.get(chatId)?.model);
    const rejection = traits.credentialRejection!;
    host.events.emit({
      type: 'host.unauthenticated',
      hostId: host.opts.hostId,
      backendId: traits.backendId,
      reason: rejection.reason(rawMessage),
    });
    host.events.emit({
      type: 'chat.error',
      chatId,
      error: { code: rejection.code, message: rejection.message(host.opts.hostId) },
      seq: host.events.nextSeq(chatId),
      ...(causeSeq !== undefined ? { causeSeq } : {}),
    });
    host.logger.error(
      { chatId, rawMessage, backendId: traits.backendId },
      "the provider rejected this host's credential; treating as unauthenticated (NO API-key fallback)",
    );
  }

  /** A side track's turn failed: said on its own track, never on the chat's status, and nothing is parked, failed over or retried for it. */
  private failOnTrack(chatId: string, err: unknown, turn: TurnRun): FailureOutcome {
    const { host } = this;
    if (host.turnControl.stated(chatId, turn.track) !== undefined) return { turnError: undefined };
    const history = host.events.historyFailure(chatId, turn.track);
    const message = history?.message ?? (err as Error).message ?? String(err);
    host.logger.error({ chatId, branchId: turn.track, err }, 'side branch turn failed');
    if (history) return { turnError: { code: 'history_write_failed', message } };
    // A usage limit is the chat's to park; any other transient failure takes the retry ladder.
    const limit = err instanceof TurnFailedError ? err.limit : undefined;
    const transient =
      statedLimitOf(limit, message) === undefined && classifyFailure(message).kind === 'transient';
    const rung =
      turn.policy.retries && transient
        ? host.recovery.nextRung(chatId, turnKey(chatId, turn.track), message)
        : undefined;
    if (rung) {
      turn.events.recovered(rung.line);
      host.sideTurns.retry(turn, rung.delayMs);
      return { turnError: { code: 'sdk_error', message } };
    }
    turn.events.emit(this.emitError(turn, 'sdk_error', message));
    return { turnError: { code: 'sdk_error', message } };
  }

  handle(chatId: string, err: unknown, turn: TurnRun): FailureOutcome {
    const { host } = this;
    if (!turn.policy.settlesChat) return this.failOnTrack(chatId, err, turn);
    const errMsg = (err as Error).message ?? String(err);
    const model = host.chatState.get(chatId)?.model;
    const traits = harnessTraitsForModel(model);
    const limit = err instanceof TurnFailedError ? err.limit : undefined;
    const failed = host.accounts.ranOn.get(chatId);
    const scopes = host.parks.scopeResetsOf(chatId);
    const plan = decideFailure(err, {
      errMsg,
      traits,
      historyFailure:
        host.events.historyFailure(chatId) ?? (err instanceof HistoryWriteError ? err : undefined),
      stopStated: host.turnControl.stated(chatId) !== undefined,
      sleptThrough: () => this.sleptThrough(errMsg, turn.startedAt),
      limit,
      now: host.now(),
      limitBehaviour: host.parks.limitBehaviour,
      hostOutOfCredit:
        traits.hostCreditAggregate && host.opts.accountService.hostOutOfCredit(chatId) === true,
      accountOutOfCredit: this.accountOutOfCredit(chatId, limit),
      failover: {
        failed,
        tried: host.accounts.triedOf(chatId),
        next: (spent: string | undefined) => {
          const chat = host.chatState.get(chatId);
          return host.opts.accountService.nextAfterExhausted(
            {
              chatId,
              model: chat?.model,
              ...(chat?.preferredAccountId !== undefined
                ? { preferredAccountId: chat.preferredAccountId }
                : {}),
            },
            spent,
            errMsg,
            limit,
          );
        },
      },
      knownResets: [
        scopes?.session,
        scopes?.week,
        host.opts.accountService.limitInfo(failed)?.resetsAt,
      ],
      credentialRejected: this.credentialRejection(chatId, errMsg) !== undefined,
    });
    if (plan.tried) host.accounts.setTried(chatId, plan.tried);
    return this.apply(chatId, err, errMsg, limit, plan.action, turn);
  }

  private apply(
    chatId: string,
    err: unknown,
    errMsg: string,
    limit: LimitFacts | undefined,
    action: FailureAction,
    turn: TurnRun,
  ): FailureOutcome {
    const { host } = this;
    const idle = (): void => {
      host.chatState.setActivity(chatId, 'idle');
      host.emitState(chatId);
    };
    switch (action.kind) {
      case 'history':
        host.reportHistoryFailure(chatId, action.failure as HistoryWriteError, turn.userMessageSeq);
        return { turnError: { code: 'history_write_failed', message: action.failure.message } };
      case 'stopped':
        idle();
        return { turnError: undefined };
      case 'turnStopped':
        return this.turnStopped(chatId, turn);
      case 'cutOff':
        host.logger.warn(
          { chatId, errMsg },
          'turn died while the host slept — the chat is interrupted until continued',
        );
        // The turn may be under way at the provider: the chat waits for Continue.
        host.recovery.markInterrupted(chatId);
        return { turnError: undefined, naturalEnd: 'cut-off' };
      case 'failover': {
        host.logger.warn(
          { chatId, spentAccount: action.failed ?? null, runningOn: action.next },
          'account out of credit — re-running this turn on an account that has some',
        );
        const origin = host.chatState.get(chatId)?.turnOrigin;
        void host.recovery
          .settle(chatId, {
            // Failover only follows a refusal the harness calls safe to send again (decideFailure).
            taken: false,
            prompt: turn.prompt,
            localId: `acct-failover-${chatId}-${host.now()}`,
            ...(turn.userMessageSeq !== undefined ? { anchorSeq: turn.userMessageSeq } : {}),
            ...(origin === 'machine' ? { origin } : {}),
          })
          ?.catch((e: unknown) => {
            host.snooze.wakeIfComplete(chatId);
            host.logger.error({ chatId, err: e }, 'account failover re-run failed to start');
          });
        idle();
        return { turnError: { code: 'sdk_error', message: errMsg } };
      }
      case 'limitPark':
        return this.parkOnLimit(chatId, errMsg, limit, action, turn);
      case 'credentialRejected':
        this.reportCredentialRejection(chatId, errMsg, turn.userMessageSeq);
        idle();
        return { turnError: { code: 'sdk_error', message: errMsg } };
      case 'modeDowngraded':
        return this.refuseModeDowngrade(chatId, action.err, errMsg, turn);
      case 'sessionAbort':
        // The SDK aborted a turn nobody stopped. It may have taken the prompt, so nothing is sent
        // again: the chat reads Interrupted and Continue is the way on (spec/12 § Continue).
        host.logger.warn({ chatId, error: errMsg }, 'session aborted without a stop');
        host.recovery.markInterrupted(chatId);
        idle();
        return { turnError: { code: 'sdk_error', message: errMsg } };
      case 'fail':
        return this.fail(chatId, err, errMsg, limit, action, turn);
    }
  }

  /** The limit this turn met, in figures: what surfaces render instead of the provider's sentence (spec/12). */
  private limitMet(
    chatId: string,
    errMsg: string,
    limit: LimitFacts | undefined,
    /** A reset the failure or the account's windows state; never the instant an auto-resume was armed for. */
    statedResetsAt: number | undefined,
  ): TurnLimit {
    const { host } = this;
    const ranOn = host.accounts.ranOn.get(chatId);
    const info = host.opts.accountService.limitInfo(ranOn);
    // The probe's reset is the window's own figure. A non-positive value is no reset at all.
    const positive = (v: number | undefined): number | undefined =>
      v !== undefined && v > 0 ? v : undefined;
    const resetsAt =
      positive(info?.resetsAt) ?? positive(limit?.resetsAt) ?? positive(statedResetsAt);
    const routing = host.opts.accountService.routing(host.chatState.get(chatId)?.model);
    return {
      ...(routing !== undefined ? { routing } : {}),
      ...(ranOn !== undefined ? { accountId: ranOn } : {}),
      ...(info?.label !== undefined ? { accountLabel: info.label } : {}),
      scope: info?.scope ?? 'unknown',
      ...(info?.utilization !== undefined ? { utilization: info.utilization } : {}),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
      ...(info?.overageBlocked !== undefined ? { overageBlocked: info.overageBlocked } : {}),
      ...(info?.overageReason !== undefined ? { overageReason: info.overageReason } : {}),
      message: errMsg,
    };
  }

  /** Is the account this turn ran on out of credit? The backend's structured limit first, then the host's usage probe. */
  private sleptThrough(errMsg: string, since: number): boolean {
    const watch = this.host.opts.sleepWatch;
    watch?.check();
    return /went to sleep/i.test(errMsg) || watch?.sleptSince(since) === true;
  }

  private accountOutOfCredit(chatId: string, limit: LimitFacts | undefined): boolean {
    const info = this.host.opts.accountService.limitInfo(this.host.accounts.ranOn.get(chatId));
    const probeBlocked =
      info?.scope !== undefined &&
      info.estimated !== true &&
      (info.resetsAt === undefined || info.resetsAt > this.host.now());
    return isAccountExhausted(limit, { probeBlocked });
  }

  /** Record the failure as the chat's last error, in memory and on disk. */
  private recordError(chatId: string, detail: LastError, meta: Record<string, unknown> = {}): void {
    this.host.chatState.setLastError(chatId, detail);
    this.persistError(chatId, detail, meta);
  }

  private persistError(
    chatId: string,
    detail: LastError,
    meta: Record<string, unknown> = {},
  ): void {
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      ...meta,
      lastError: detail,
      updatedAt: this.host.now(),
    }));
  }

  private emitError(
    turn: TurnRun,
    code: ChatErrorCode,
    message: string,
    provider?: ProviderError,
  ): ChatErrorEvent {
    const { userMessageSeq: causeSeq } = turn;
    return {
      type: 'chat.error',
      chatId: turn.chatId,
      error: { code, message, ...(provider ? { provider } : {}) },
      seq: turn.events.nextSeq(),
      ...(causeSeq !== undefined ? { causeSeq } : {}),
    };
  }

  private parkOnLimit(
    chatId: string,
    errMsg: string,
    limit: LimitFacts | undefined,
    action: Extract<FailureAction, { kind: 'limitPark' }>,
    turn: TurnRun,
  ): FailureOutcome {
    const { host } = this;
    const { next, resumeAt, statedResetsAt } = action;
    const now = host.now();
    const hold = this.limitMet(chatId, errMsg, limit, statedResetsAt);
    host.parks.park(chatId, 'credit', {
      message: turn.prompt,
      localId: turn.localId,
      retryOfSeq: turn.anchorSeq,
      taken: this.taken(chatId, turn),
      limitNext: next,
      limit: hold,
      ...(resumeAt !== undefined ? { resumeAt } : {}),
    });
    // A usage limit is a failed turn that happens to be owed: `errored`, with patch's own words as
    // the last error. The transcript bubble carries the detail, so a short wait gets no error row.
    const stated = statedLimitOf(limit, errMsg);
    const message =
      stated === undefined
        ? errMsg
        : limitFailureMessage(stated, {
            ...(hold.accountLabel !== undefined ? { accountLabel: hold.accountLabel } : {}),
            ...(hold.resetsAt !== undefined ? { resetsAt: hold.resetsAt } : {}),
          });
    // On disk too: chat state is memory, and the boot re-arm reads the reason for the park back.
    // `status` stays `active`: a parked turn is a chat with work owed, not a dead one.
    const detail: LastError = { code: 'sdk_error', message, at: now, outOfCredit: true };
    host.chatState.setLastError(chatId, detail);
    host.chatState.setActivity(chatId, 'errored');
    const provider = providerErrorOf(
      harnessTraitsForModel(host.chatState.get(chatId)?.model).backendId,
      errMsg,
    );
    if (resumeAt === undefined || resumeAt - now > LONG_CREDIT_WAIT_MS) {
      turn.events.emit(this.emitError(turn, 'sdk_error', message, provider));
    }
    this.persistError(chatId, detail);
    host.emitState(chatId);
    if (resumeAt === undefined) {
      host.parks.disarm(chatId);
      host.logger.warn(
        { chatId, next, errMsg },
        next === 'switch_provider'
          ? 'limit hit — turn paused until the reset; the chat offers a provider switch and nothing runs until the user chooses'
          : 'out of credit or no stated reset — turn parked until the user continues it',
      );
    } else {
      host.logger.warn(
        { chatId, resumeAt, delayMs: resumeAt - now },
        'rate limit hit — scheduling auto-resume',
      );
      host.parks.armReset(chatId, resumeAt);
    }
    return { turnError: { code: 'sdk_error', message, provider } };
  }

  /** The agent's process ended with neither a result nor an error: said as the fact, with nothing retried. */
  private turnStopped(chatId: string, turn: TurnRun): FailureOutcome {
    const { host } = this;
    const code = 'turn_stopped' as const;
    this.recordError(chatId, { code, message: '', at: host.now() }, { status: 'errored' });
    host.chatState.setActivity(chatId, 'errored');
    host.emitState(chatId);
    turn.events.emit(this.emitError(turn, code, ''));
    host.logger.warn({ chatId }, 'the agent process ended without a result or an error');
    return { turnError: { code, message: '' } };
  }

  /**
   * Claude Code ran the turn in a permission mode nobody chose. Every retry would resolve to the
   * same substitution, so it is reported and stopped: the fix is a person's decision.
   */
  private refuseModeDowngrade(
    chatId: string,
    err: PermissionModeDowngradedError,
    errMsg: string,
    turn: TurnRun,
  ): FailureOutcome {
    const { host } = this;
    const code = 'permission_mode_downgraded' as const;
    turn.events.emit(this.emitError(turn, code, errMsg));
    this.recordError(chatId, { code, message: errMsg, at: host.now() }, { status: 'errored' });
    host.chatState.setActivity(chatId, 'errored');
    host.emitState(chatId);
    host.logger.error(
      {
        chatId,
        requested: err.requested,
        effective: err.effective,
        model: host.chatState.get(chatId)?.model ?? null,
      },
      'permission mode downgraded by the agent — turn refused',
    );
    return { turnError: { code, message: errMsg } };
  }

  private fail(
    chatId: string,
    err: unknown,
    errMsg: string,
    limit: LimitFacts | undefined,
    action: Extract<FailureAction, { kind: 'fail' }>,
    turn: TurnRun,
  ): FailureOutcome {
    const { host } = this;
    const { sessionInvalid, blockedOnCredit, retry } = action;
    const traits = harnessTraitsForModel(host.chatState.get(chatId)?.model);
    const code: ChatErrorCode = sessionInvalid ? traits.sessionLostCode : 'sdk_error';
    if (sessionInvalid) {
      // Clear the session so the next input starts fresh (spec/04 line 46), in the provider's own words.
      const cur = host.chatState.get(chatId);
      if (cur) {
        cur.sessionId = undefined;
        cur.status = 'errored';
        host.metaStore.update(chatId, (m) => {
          const { sessionId: _drop, ...rest } = m;
          void _drop;
          return {
            ...rest,
            status: 'errored',
            lastError: { code, message: errMsg, at: host.now() },
            updatedAt: host.now(),
          };
        });
      }
      // A hydrated chat is pinned to RESUME-only (F1 guard); with no session id that would reject every
      // future turn, so the recovery turn must be treated as a legitimate first turn (spec/04 line 46).
      host.startup.hydratedFromDisk.delete(chatId);
      host.specialThread.retireSession(chatId, {
        why: 'the provider could not resume its session',
      });
    }
    // A failure that stated nothing, on a host with no credit anywhere, is still a turn blocked on
    // credit and is RECORDED as one: the stored `lastError` is the only evidence the credit-return
    // sweep has. Patch's account goes first; the real failure is preserved in full after it.
    const stated = statedLimitOf(limit, errMsg);
    const block = blockedOnCredit ? this.limitMet(chatId, errMsg, limit, undefined) : undefined;
    const message =
      stated !== undefined
        ? limitFailureMessage(stated, {
            ...(block?.accountLabel !== undefined ? { accountLabel: block.accountLabel } : {}),
            ...(block?.resetsAt !== undefined ? { resetsAt: block.resetsAt } : {}),
          })
        : action.hostOutOfCredit
          ? `Usage limit reached — every account on this host is out of credit. The turn also failed with: ${errMsg}`
          : describeTurnFailure(errMsg, { sleptThrough: false });
    // THE PARK COMES BEFORE THE RECORD OF THE FAILURE: a restart reads a failed turn nothing owes as
    // settled, so a host that dies between the two must find the turn owed.
    if (turn.policy.parks && retry === 'park') {
      host.parks.park(chatId, 'credit', {
        message: turn.prompt,
        localId: turn.localId,
        retryOfSeq: turn.anchorSeq,
        taken: this.taken(chatId, turn),
        limitNext: 'ask',
        ...(block ? { limit: block } : {}),
      });
    } else if (turn.policy.retries && retry === 'ladder') {
      host.parks.scheduleRetry(
        chatId,
        turn.prompt,
        errMsg,
        turn.anchorSeq,
        this.taken(chatId, turn),
      );
    }
    const detail = {
      code,
      message,
      at: host.now(),
      ...(blockedOnCredit ? { outOfCredit: true as const } : {}),
    };
    const provider = providerErrorOf(traits.backendId, errMsg);
    const errorEvent = this.emitError(turn, code, message, provider);
    if (sessionInvalid) host.chatState.setLastError(chatId, detail);
    else this.recordError(chatId, detail);
    host.chatState.setActivity(chatId, 'errored');
    // Said on THIS frame, before the error: the server decides whether to notify on the edge into `errored`.
    host.emitState(chatId);
    turn.events.emit(errorEvent);
    host.logger.error({ chatId, err, code }, 'SDK run errored');
    if (retry === 'permanent') {
      host.logger.warn(
        { chatId, errMsg, reason: classifyFailure(errMsg).reason },
        'failure classified permanent — not retrying',
      );
    } else if (retry === 'ladder') {
      // Loud on purpose: a failure that reaches the ladder matched no stated limit, so if it WAS a
      // limit this is the unrecognised shape that needs teaching.
      host.logger.warn(
        { chatId, errMsg, limit: limit ?? null },
        `failure matched no stated limit and no reset — transient (${classifyFailure(errMsg).reason}), on the retry ladder (scheduled above)`,
      );
    }
    return { turnError: { code, message, provider } };
  }
}
