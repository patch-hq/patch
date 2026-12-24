// Q3 — "what came back?" A turn that did not finish is handed to whoever owns the fact it met, and goes back
// to Q1; a turn that met nothing anyone owns ends with the error, said once. Nothing here changes a chat.

import { PromptRenderError, type ChatErrorCode } from '@patch/wire';
import { HistoryWriteError } from '../../chatLog.js';
import { CredentialUnanswered } from '../../credentialBroker.js';
import { harnessTraitsForModel } from '../../harnesses.js';
import { statedLimitOf } from '../../limitFailure.js';
import { PermissionModeDowngradedError } from '../../providers/claude/permissions.js';
import { TurnFailedError } from '../../providers/claude/limits.js';
import { TurnContinuedError } from '../../turnStopped.js';
import { isAccountExhausted, type Availability, type RunAnswer } from '../../availability/index.js';

/** A turn that cannot go on and says why: Q1's `never`, or a process that kept dying. */
export class TurnRefused extends Error {
  constructor(
    readonly code: ChatErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'TurnRefused';
  }
}

export type Verdict =
  /** The turn was ended on purpose, or its process went and a new one carries it: nothing is said. */
  | { kind: 'quiet' }
  /** The fact was handed to its owner; the turn asks Q1 again. */
  | { kind: 'again' }
  | {
      kind: 'ends';
      code: ChatErrorCode;
      message: string;
      /** Nothing named the cause: logged raw and tagged, to be found and named. */
      unclassified?: true;
      history?: HistoryWriteError;
      /** The chat is told and stays re-runnable, not errored: the person fixes the credential and sends again. */
      idle?: true;
    };

export interface JudgeFacts {
  model: string | undefined;
  /** The account the attempt ran on, when it ran on one. */
  ranOn: string | undefined;
  stopStated: boolean;
  historyFailure: Error | undefined;
  availability: Pick<Availability, 'noteRefusal' | 'noteSignedOut' | 'reachability'>;
  /** Q1 asked again for this turn. */
  ask(): Promise<RunAnswer>;
  /** The answer the attempt started on. */
  went: RunAnswer;
  session: {
    has(): boolean;
    /** The provider can no longer resume it: the chat has none from here on. */
    forget(): void;
  };
  /** The credential was refused: Settings is told, and the chat is told in its own words. */
  rejected(message: string): { code: ChatErrorCode; message: string };
}

const sameGo = (a: RunAnswer, b: RunAnswer): boolean =>
  a.kind === 'go' && b.kind === 'go' && a.accountId === b.accountId;

export async function judge(err: unknown, f: JudgeFacts): Promise<Verdict> {
  if (f.historyFailure) {
    return {
      kind: 'ends',
      code: 'history_write_failed',
      message: f.historyFailure.message,
      ...(f.historyFailure instanceof HistoryWriteError ? { history: f.historyFailure } : {}),
    };
  }
  if (f.stopStated || err instanceof TurnContinuedError) return { kind: 'quiet' };
  const message = (err as Error).message ?? String(err);
  const traits = harnessTraitsForModel(f.model);
  const ends = (code: ChatErrorCode, extra: { unclassified?: true } = {}): Verdict => ({
    kind: 'ends',
    code,
    message,
    ...extra,
  });
  // A hand-off must change the answer Q1 gives; one that does not means its owner did not take the fact.
  const handedOff = async (): Promise<Verdict> =>
    sameGo(f.went, await f.ask())
      ? {
          kind: 'ends',
          code: 'sdk_error',
          message: `${message} (reported to its owner, which still says the turn can run: not tried again)`,
        }
      : { kind: 'again' };

  if (err instanceof TurnRefused) return ends(err.code);
  const limit = err instanceof TurnFailedError ? err.limit : undefined;
  if (statedLimitOf(limit) !== undefined || isAccountExhausted(limit)) {
    if (f.ranOn === undefined) return ends('sdk_error');
    f.availability.noteRefusal(f.ranOn, f.model, { limit, message });
    return handedOff();
  }
  if (traits.credentialRejection?.matches(message)) {
    const said = f.rejected(message);
    // With no account to hand it to there is nothing to wait on: the person is told and the chat stays idle.
    if (f.ranOn === undefined)
      return { kind: 'ends', code: said.code, message: said.message, idle: true };
    f.availability.noteSignedOut(f.ranOn, said.message);
    return handedOff();
  }
  if (
    err instanceof CredentialUnanswered &&
    (await f.availability.reachability.noteFailure(f.availability.reachability.server, err))
  )
    return handedOff();
  if (err instanceof PermissionModeDowngradedError) return ends('permission_mode_downgraded');
  if (traits.sessionLost(err)) {
    if (f.session.has()) f.session.forget();
    return ends(traits.sessionLostCode);
  }
  const permanent =
    (err instanceof TurnFailedError && err.permanent) || err instanceof PromptRenderError;
  const origin = traits.apiOrigin;
  if (
    !permanent &&
    origin !== undefined &&
    (await f.availability.reachability.noteFailure(origin, err))
  )
    return handedOff();
  return ends('sdk_error', err instanceof TurnFailedError ? {} : { unclassified: true });
}
