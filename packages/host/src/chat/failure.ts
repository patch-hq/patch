import { CONTINUE_TEXT, PromptRenderError } from '@patch/wire';
import type { ChatErrorCode, ChatErrorEvent, ProviderError, TurnLimit } from '@patch/wire';
import { accountKey } from './accountRoute.js';
import { isAccountExhausted } from '../accountFailover.js';
import {
  harnessTraitsForModel,
  type CredentialRejection,
  type HarnessTraits,
} from '../harnesses.js';
import { limitFailureMessage, statedLimitOf } from '../limitFailure.js';
import { PermissionModeDowngradedError } from '../providers/claude/permissions.js';
import { TurnFailedError, type LimitFacts } from '../providers/claude/limits.js';
import { HistoryWriteError } from '../chatLog.js';
import type { ChatLastError } from '../chatState.js';
import type { ChatPart } from './context.js';
import type { TurnRun } from './turnRun.js';
import { TurnContinuedError } from '../turnStopped.js';
import { RETRY_POLICY, type RetryClass } from '../retryPolicy.js';
import { providerErrorOf, type TurnError } from '../providerError.js';

/** The facts about a turn's failure that decide what happens next; nothing here changes state. */
export interface FailureFacts {
  traits: HarnessTraits;
  historyFailure: Error | undefined;
  /** The host ended the turn on purpose (a stop, a promote). */
  stopStated: boolean;
  limit: LimitFacts | undefined;
  now: number;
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
  /** A turn that may wait and go again. */
  canWait: boolean;
  /** Times in a row this chat's turn has already been tried again for a failure nothing named (`broken`). */
  brokenTries: number;
  /** Whether the provider answers from here at all; asked only when nothing else has named the cause. */
  reachable: () => Promise<boolean>;
  /** The host's link to the server is up: a provider that cannot be reached then is an outage, not no network. */
  linkUp: boolean;
}

export type FailureAction =
  | { kind: 'history'; failure: Error }
  | { kind: 'stopped' }
  | { kind: 'continued' }
  | { kind: 'failover'; failed: string | undefined; next: string }
  /** No account the chat may use has credit: it waits for credit (retryPolicy.ts `credit`), at the stated reset or sooner. */
  | { kind: 'credit'; resumeAt: number | undefined }
  | { kind: 'credentialRejected' }
  | { kind: 'modeDowngraded'; err: PermissionModeDowngradedError }
  | { kind: 'wait'; cause: RetryClass; unreachable?: true }
  | {
      kind: 'fail';
      sessionInvalid: boolean;
      blockedOnCredit: boolean;
      hostOutOfCredit: boolean;
      /** Nothing named the cause: it is failed loudly and tagged, to be found and named later. */
      unclassified: boolean;
    };

/** What to do about a failure, and the accounts the failover walk has now tried. */
export interface FailurePlan {
  action: FailureAction;
  tried?: ReadonlySet<string>;
}

/** Network errors by errno, as Node and `fetch` (on `cause`) state them. */
const TRANSIENT_ERRNO = new Set([
  'ENOTFOUND',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EPIPE',
]);
/**
 * TEXT MATCH, kept because nothing structured exists: Claude Code reports a dead connection as an error result
 * whose only fields are words ("API Error: Connection refused … (ECONNREFUSED)"; its `api_error_status` is null).
 */
const CONNECTION_WORDS =
  /\b(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EPIPE)\b|connection (refused|reset|error)|fetch failed|socket hang up|network (error|is unreachable)/i;

/**
 * Whether a failure names a cause that passes by itself, from the facts the error carries: the provider's own
 * statement (a 5xx, `server_error`, Codex's overload kinds: `TurnFailedError.passing`), an errno on it or its
 * `cause`, or an abort nobody asked for.
 */
export function passingCause(err: unknown): boolean {
  if (err instanceof TurnFailedError && err.passing) return true;
  if (!(err instanceof Error)) return false;
  const code =
    (err as { code?: unknown }).code ?? (err.cause as { code?: unknown } | undefined)?.code;
  return (
    err.name === 'AbortError' ||
    (typeof code === 'string' && TRANSIENT_ERRNO.has(code)) ||
    CONNECTION_WORDS.test(err.message)
  );
}

/**
 * THE decision: a turn ends failed for a permanent, named cause (`history`, `credentialRejected`, `modeDowngraded`,
 * `fail`), or it waits for a named reason (`continued`, `failover`, `credit`, `wait`), or it was ended on
 * purpose (`stopped`). Every provider and every path comes through here.
 */
export async function decideFailure(err: unknown, f: FailureFacts): Promise<FailurePlan> {
  if (f.historyFailure) return { action: { kind: 'history', failure: f.historyFailure } };
  if (f.stopStated) return { action: { kind: 'stopped' } };
  if (err instanceof TurnContinuedError) return { action: { kind: 'continued' } };
  const { limit, traits } = f;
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
  const stated = statedLimitOf(limit);
  const blockedOnCredit = stated !== undefined || hostOutOfCredit || limit?.resetsAt !== undefined;
  if (blockedOnCredit && f.canWait) {
    // The SOONEST window, so a 5-hour session limit is not deferred to the 7-day week's reset. No stated
    // reset is no timer: the wait ends when an account the chat may use shows credit.
    const candidates = [...f.knownResets, limit?.resetsAt].filter(
      (t): t is number => t !== undefined && t > f.now,
    );
    const resumeAt = candidates.length > 0 ? Math.min(...candidates) : undefined;
    return { action: { kind: 'credit', resumeAt }, ...(tried ? { tried } : {}) };
  }
  const withTried = (action: FailureAction): FailurePlan => ({
    action,
    ...(tried ? { tried } : {}),
  });
  if (f.credentialRejected) return withTried({ kind: 'credentialRejected' });
  if (err instanceof PermissionModeDowngradedError)
    return withTried({ kind: 'modeDowngraded', err });
  const sessionInvalid = traits.sessionLost(err);
  if (!sessionInvalid && !blockedOnCredit && f.canWait && !permanentCause(err)) {
    // Safe to go on from, so one of the retry policy's three classes (retryPolicy.ts).
    if (!(await f.reachable()))
      return withTried(
        f.linkUp
          ? { kind: 'wait', cause: 'outage', unreachable: true }
          : { kind: 'wait', cause: 'network' },
      );
    if (passingCause(err)) return withTried({ kind: 'wait', cause: 'outage' });
    if (f.brokenTries + 1 < RETRY_POLICY.broken.tries)
      return withTried({ kind: 'wait', cause: 'broken' });
  }
  // The catch-all: a provider's own refusal, a lost session, a credit block and a passing cause are all named.
  const unclassified =
    !sessionInvalid && !blockedOnCredit && !(err instanceof TurnFailedError) && !passingCause(err);
  return withTried({
    kind: 'fail',
    sessionInvalid,
    blockedOnCredit,
    hostOutOfCredit,
    unclassified,
  });
}

/** The provider's own statement that this request is refused for good: no wait or retry changes the answer. */
function permanentCause(err: unknown): boolean {
  return (err instanceof TurnFailedError && err.permanent) || err instanceof PromptRenderError;
}

export type FailureHost = ChatPart<
  | 'recovery'
  | 'accounts'
  | 'parks'
  | 'turnControl'
  | 'startup'
  | 'specialThread'
  | 'sideTurns'
  | 'snooze'
  | 'reportHistoryFailure',
  'hostId' | 'accountService' | 'durableTurns' | 'providerReachable' | 'isLinkOnline'
>;

type LastError = ChatLastError;

export interface FailureOutcome {
  turnError: TurnError | undefined;
}

/** Turns a turn's failure into what the chat shows, and what it owes. */
export class FailureHandler {
  constructor(private readonly host: FailureHost) {}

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

  async handle(chatId: string, err: unknown, turn: TurnRun): Promise<FailureOutcome> {
    const { host } = this;
    // A side branch's turn is decided the same way, on the account it ran on; only where its verdict lands differs.
    const side = !turn.policy.settlesChat;
    const acct = accountKey(chatId, turn.track);
    const errMsg = (err as Error).message ?? String(err);
    const model = host.chatState.get(chatId)?.model;
    const traits = harnessTraitsForModel(model);
    const limit = err instanceof TurnFailedError ? err.limit : undefined;
    const failed = host.accounts.ranOn.get(acct);
    const scopes = host.parks.scopeResetsOf(chatId);
    const plan = await decideFailure(err, {
      traits,
      historyFailure:
        host.events.historyFailure(chatId, turn.track) ??
        (err instanceof HistoryWriteError ? err : undefined),
      stopStated: host.turnControl.stated(chatId, turn.track) !== undefined,
      limit,
      now: host.now(),
      hostOutOfCredit:
        traits.hostCreditAggregate && host.opts.accountService.hostOutOfCredit(chatId) === true,
      accountOutOfCredit: this.accountOutOfCredit(failed, limit),
      failover: {
        failed,
        tried: host.accounts.triedOf(acct),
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
      canWait: side ? traits.apiOrigin !== undefined : turn.policy.parks,
      brokenTries: side
        ? host.parks.branchBrokenTries(chatId, turn.track!)
        : host.parks.brokenTries(chatId),
      linkUp: host.opts.isLinkOnline?.() === true,
      reachable: async () =>
        traits.apiOrigin === undefined || (await host.opts.providerReachable(traits.apiOrigin)),
    });
    if (plan.tried) host.accounts.setTried(acct, plan.tried);
    if (side && plan.action.kind !== 'wait') host.parks.forgetBranchTries(chatId, turn.track!);
    if (side) return this.applyOnTrack(chatId, err, errMsg, limit, plan.action, turn);
    // A turn that is not waiting again has used up its tries: the next one starts afresh.
    if (plan.action.kind !== 'wait') host.parks.forgetTries(chatId);
    return this.apply(chatId, err, errMsg, limit, plan.action, turn);
  }

  /** The turn is safe to go on from: it waits as its class says (retryPolicy.ts), and says why on the chat's status. */
  private park(
    chatId: string,
    cause: RetryClass,
    unreachable: boolean,
    err: unknown,
    turn: TurnRun,
  ): FailureOutcome {
    const { host } = this;
    host.parks.parkWait(
      chatId,
      {
        message: turn.prompt,
        localId: turn.localId,
        retryOfSeq: turn.anchorSeq,
        taken: turn.acknowledged,
      },
      cause,
      unreachable,
    );
    host.chatState.setActivity(chatId, 'idle');
    host.emitState(chatId);
    host.logger.warn(
      { chatId, cause, err },
      cause === 'network'
        ? 'no network: the turn waits for the connection'
        : unreachable
          ? 'provider unreachable while the server link is up: the turn waits, then tries again'
          : cause === 'outage'
            ? 'provider erroring: the turn waits, then tries again'
            : 'turn failed with no named cause: it will be tried again',
    );
    return { turnError: undefined };
  }

  /** A side track's verdict: said or waited out on its own track, never on the chat's status, and nothing parked or failed over. */
  private applyOnTrack(
    chatId: string,
    err: unknown,
    errMsg: string,
    limit: LimitFacts | undefined,
    action: FailureAction,
    turn: TurnRun,
  ): FailureOutcome {
    const { host } = this;
    const traits = harnessTraitsForModel(host.chatState.get(chatId)?.model);
    const branchId = turn.track!;
    // What the agent took is carried on with one visible Continue; what it never took is sent as it was.
    const message = turn.acknowledged ? CONTINUE_TEXT : turn.prompt;
    const said = (
      code: ChatErrorCode,
      message: string,
      extra: Partial<TurnError> = {},
    ): FailureOutcome => {
      turn.events.emit(this.emitError(turn, code, message, extra.provider));
      host.logger.error({ chatId, branchId: turn.track, err, code }, 'side branch turn failed');
      return { turnError: { code, message, ...extra } };
    };
    switch (action.kind) {
      case 'stopped':
      case 'continued':
        return { turnError: undefined };
      case 'history':
        return { turnError: { code: 'history_write_failed', message: action.failure.message } };
      case 'wait': {
        host.parks.waitOnBranch(
          chatId,
          branchId,
          action.cause,
          action.unreachable === true,
          message,
        );
        host.logger.warn(
          { chatId, branchId, cause: action.cause, err },
          'side branch turn waits, then tries again',
        );
        return { turnError: undefined };
      }
      case 'credentialRejected': {
        const rejection = this.credentialRejection(chatId, errMsg)!;
        return said(rejection.code, rejection.message(host.opts.hostId));
      }
      case 'modeDowngraded':
        return said('permission_mode_downgraded', errMsg);
      case 'fail': {
        const code: ChatErrorCode = action.sessionInvalid ? traits.sessionLostCode : 'sdk_error';
        const provider = providerErrorOf(traits.backendId, errMsg);
        return said(code, errMsg, {
          provider,
          ...(action.unclassified
            ? this.unclassified(chatId, err, traits.backendId, provider)
            : {}),
        });
      }
      case 'failover':
        host.logger.warn(
          { chatId, branchId, spentAccount: action.failed ?? null, runningOn: action.next },
          'account out of credit — re-running this side branch turn on an account that has some',
        );
        // Only a refusal the harness calls safe to send again fails over, so nothing was taken.
        host.sideTurns
          .send({ chatId, branchId, message, localId: `acct-failover-${branchId}-${host.now()}` })
          .catch((e: unknown) => {
            host.logger.error({ chatId, branchId, err: e }, 'side branch failover re-run failed');
          });
        return { turnError: undefined };
      case 'credit': {
        host.parks.waitOnBranchCredit(
          chatId,
          branchId,
          message,
          this.limitMet(chatId, turn.track, errMsg, limit, action.resumeAt),
          action.resumeAt,
        );
        host.logger.warn(
          { chatId, branchId, resumeAt: action.resumeAt ?? null, err },
          'out of credit: the side branch turn waits for credit on an account it may use',
        );
        return { turnError: undefined };
      }
    }
  }

  /** The failure matched no named cause: logged with everything raw, and tagged on the turn's error. */
  private unclassified(
    chatId: string,
    err: unknown,
    backendId: string,
    provider: ProviderError | undefined,
  ): { unclassified: true } {
    this.host.logger.error(
      { chatId, err, provider: backendId, providerError: provider, unclassified: true },
      'turn failed with no named cause (unclassified): find it and name it in decideFailure',
    );
    return { unclassified: true };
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
      case 'continued':
        return { turnError: undefined };
      case 'wait':
        return this.park(chatId, action.cause, action.unreachable === true, err, turn);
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
            host.logger.error({ chatId, err: e }, 'account failover re-run failed to start');
          });
        idle();
        return { turnError: { code: 'sdk_error', message: errMsg } };
      }
      case 'credit':
        return this.waitForCredit(chatId, errMsg, limit, action.resumeAt, turn, err);
      case 'credentialRejected':
        this.reportCredentialRejection(chatId, errMsg, turn.userMessageSeq);
        idle();
        return { turnError: { code: 'sdk_error', message: errMsg } };
      case 'modeDowngraded':
        return this.refuseModeDowngrade(chatId, action.err, errMsg, turn);
      case 'fail':
        return this.fail(chatId, err, errMsg, limit, action, turn);
    }
  }

  /** The limit this turn met, in figures: what surfaces render instead of the provider's sentence (spec/12). */
  private limitMet(
    chatId: string,
    track: string | undefined,
    errMsg: string,
    limit: LimitFacts | undefined,
    /** A reset the failure or the account's windows state; never the instant an auto-resume was armed for. */
    statedResetsAt: number | undefined,
  ): TurnLimit {
    const { host } = this;
    const ranOn = host.accounts.ranOn.get(accountKey(chatId, track));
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
  private accountOutOfCredit(ranOn: string | undefined, limit: LimitFacts | undefined): boolean {
    const info = this.host.opts.accountService.limitInfo(ranOn);
    const probeBlocked =
      info?.scope !== undefined && (info.resetsAt === undefined || info.resetsAt > this.host.now());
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

  /**
   * No account this chat may use has credit: the turn waits (retryPolicy.ts `credit`). It is owed, not failed: no error
   * row, no message, no `errored` status. It is released at the stated reset, or by the first reading that shows credit.
   */
  private waitForCredit(
    chatId: string,
    errMsg: string,
    limit: LimitFacts | undefined,
    resumeAt: number | undefined,
    turn: TurnRun,
    err: unknown,
  ): FailureOutcome {
    const { host } = this;
    const now = host.now();
    const hold = this.limitMet(chatId, undefined, errMsg, limit, resumeAt);
    host.parks.park(chatId, {
      message: turn.prompt,
      localId: turn.localId,
      retryOfSeq: turn.anchorSeq,
      taken: turn.acknowledged,
      limit: hold,
      ...(resumeAt !== undefined ? { resumeAt } : {}),
    });
    host.chatState.setActivity(chatId, 'idle');
    host.emitState(chatId);
    host.logger.warn(
      {
        chatId,
        resumeAt: resumeAt ?? null,
        delayMs: resumeAt !== undefined ? resumeAt - now : null,
        err,
      },
      resumeAt !== undefined
        ? 'out of credit: the turn waits for the reset or for credit on an account it may use'
        : 'out of credit, no reset stated: the turn waits for credit on an account it may use',
    );
    if (resumeAt !== undefined) host.parks.armReset(chatId, resumeAt);
    return { turnError: undefined };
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
    const { sessionInvalid, blockedOnCredit } = action;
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
    const stated = statedLimitOf(limit);
    const block = blockedOnCredit
      ? this.limitMet(chatId, undefined, errMsg, limit, undefined)
      : undefined;
    const message =
      stated !== undefined
        ? limitFailureMessage(stated, {
            ...(block?.accountLabel !== undefined ? { accountLabel: block.accountLabel } : {}),
            ...(block?.resetsAt !== undefined ? { resetsAt: block.resetsAt } : {}),
          })
        : action.hostOutOfCredit
          ? `Usage limit reached — every account on this host is out of credit. The turn also failed with: ${errMsg}`
          : errMsg;
    const detail = { code, message, at: host.now() };
    const provider = providerErrorOf(traits.backendId, errMsg);
    const errorEvent = this.emitError(turn, code, message, provider);
    if (sessionInvalid) host.chatState.setLastError(chatId, detail);
    else this.recordError(chatId, detail);
    host.chatState.setActivity(chatId, 'errored');
    // Said on THIS frame, before the error: the server decides whether to notify on the edge into `errored`.
    host.emitState(chatId);
    turn.events.emit(errorEvent);
    host.logger.error({ chatId, err, code }, 'SDK run errored');
    return {
      turnError: {
        code,
        message,
        provider,
        ...(action.unclassified ? this.unclassified(chatId, err, traits.backendId, provider) : {}),
      },
    };
  }
}
