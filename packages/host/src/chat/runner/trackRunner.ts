// One runner per (chat, track). It is the only thing that starts a turn, and a turn's whole life goes round
// the same three questions:
//
//   Q1 can this model run now?   (`admit`)    go → start; wait → pause here until an owner says it may differ;
//                                              never → the turn ends with the owner's error
//   Q2 what should be sent?      (`admit`)    Continue when the provider's session holds the turn, else the original
//   Q3 what came back?           (`judge`)    finished → end; a refusal goes to its owner and the turn asks Q1 again;
//                                              anything else ends with the error, said once
//
// The turn itself is the ledger entry (`session/ledger.ts`); a waiting turn is an entry the runner has not
// started. What the chat shows while it waits is read from `wait`.

import type { ChatErrorCode } from '@patch/wire';
import { HistoryWriteError } from '../../chatLog.js';
import { harnessTraitsForModel } from '../../harnesses.js';
import { providerErrorOf, type TurnError } from '../../providerError.js';
import type { Ledger } from '../../session/ledger.js';
import { accountKey } from '../accountRoute.js';
import type { ChatPart } from '../context.js';
import type { TurnRun } from '../turnRun.js';
import type { RunAnswer, RunRequest } from '../../availability/index.js';
import { judge, TurnRefused, type Verdict } from './outcome.js';
import { chooseWhatToSend } from './sessionHolds.js';

/** Unexpected process exits in a row before the turn is given up on; any completed turn starts the count afresh. */
export const MAX_PROCESS_DEATHS = 3;

export type Waiting = Extract<RunAnswer, { kind: 'wait' }> & { since: number };

export type RunnerHost = ChatPart<
  | 'accounts'
  | 'availability'
  | 'branches'
  | 'delegates'
  | 'hostFacts'
  | 'metaStore'
  | 'preflight'
  | 'reportHistoryFailure'
  | 'specialThread'
  | 'startup'
  | 'turnControl',
  'hostId'
>;

export interface RunnerWiring {
  chatId: string;
  branchId: string;
  /** A side branch reports on its own track and never on the chat's status. */
  side(): boolean;
  ledger: Ledger;
  /** Ask the session to hand over what it owes, which asks `admit` if it needs a new process. */
  deliver(): Promise<void>;
  /** End what is accepted, with this error, as a turn that failed. */
  refuse(err: Error): Promise<void>;
  /** The branch has nothing running: its hold on the chat is let go while it waits. */
  rest(): void;
  /** Whether the host has finished starting up: until it has, nothing is started. */
  ready(): Promise<void> | undefined;
  /** A waiting runner is told when an owner's answer may differ. */
  watch(runner: TrackRunner, on: boolean): void;
}

export class TrackRunner {
  /** Why the turn waits, while it does. */
  wait: Waiting | undefined;
  private went: RunAnswer | undefined;
  private deaths = 0;
  private again = false;

  constructor(
    private readonly host: RunnerHost,
    private readonly o: RunnerWiring,
  ) {}

  get chatId(): string {
    return this.o.chatId;
  }

  get track(): string | undefined {
    return this.o.side() ? this.o.branchId : undefined;
  }

  private get key(): string {
    return accountKey(this.o.chatId, this.track);
  }

  // ---- Q1 and Q2 ----------------------------------------------------------------------------

  /** The gate the session asks before it starts a process: the account to start on, or undefined while the turn waits or ends. */
  async admit(): Promise<{ accountId: string | undefined } | undefined> {
    await this.o.ready();
    const answer = await this.host.availability.canRun(this.request());
    if (answer.kind === 'never') {
      this.paused(undefined);
      await this.o.refuse(
        new TurnRefused(answer.error.code as ChatErrorCode, answer.error.message),
      );
      return undefined;
    }
    if (answer.kind === 'wait') {
      this.paused({ ...answer, since: this.wait?.since ?? this.host.now() });
      return undefined;
    }
    this.paused(undefined);
    this.went = answer;
    const chat = this.host.chatState.require(this.o.chatId);
    if (this.track === undefined) this.host.preflight.retireOrphanedSession(this.o.chatId, chat);
    chooseWhatToSend(this.o.ledger, {
      model: chat.model,
      sessionId: this.host.branches.sessionOf(this.o.chatId, this.track),
    });
    return { accountId: answer.accountId };
  }

  request(): RunRequest {
    const chat = this.host.chatState.require(this.o.chatId);
    return {
      chatId: this.o.chatId,
      ...(this.track !== undefined ? { track: this.track } : {}),
      model: chat.model,
      folder: chat.folder,
      ...(chat.preferredAccountId !== undefined
        ? { pinnedAccountId: chat.preferredAccountId }
        : {}),
      ...(chat.sessionAccountId !== undefined ? { preferredAccountId: chat.sessionAccountId } : {}),
    };
  }

  /** Enter or leave the waiting state, saying so where the chat shows it. */
  private paused(next: Waiting | undefined): void {
    const before = this.wait;
    const same =
      JSON.stringify(before?.reason) === JSON.stringify(next?.reason) &&
      before?.until === next?.until;
    this.wait = next;
    this.o.watch(this, next !== undefined);
    if (next !== undefined) this.o.rest();
    if (same) return;
    if (next !== undefined) {
      this.host.logger.warn(
        {
          chatId: this.o.chatId,
          track: this.track,
          reason: next.reason.kind,
          until: next.until ?? null,
        },
        'the turn waits: its model cannot run yet',
      );
    }
    if (!this.o.side()) {
      this.host.emitState(this.o.chatId);
      this.host.hostFacts.emit(this.o.chatId);
      if (next !== undefined) this.host.delegates.onTurnSettled(this.o.chatId);
    }
  }

  /** An owner's answer may differ (or a person asked again): the turn asks Q1 afresh. */
  kick(): void {
    this.o.deliver().catch((err: unknown) => {
      this.host.logger.error(
        { chatId: this.o.chatId, err },
        'a waiting turn could not be asked again',
      );
    });
  }

  /** A person pressed resume: one real attempt on the account that held it. Whether anything waited. */
  resumeNow(): boolean {
    const { wait } = this;
    if (wait === undefined) return false;
    const account =
      wait.reason.kind === 'limit'
        ? wait.reason.limit.accountId
        : wait.reason.kind === 'signedOut'
          ? wait.reason.accountId
          : undefined;
    if (account !== undefined) this.host.availability.forgetMarks([account]);
    this.kick();
    return true;
  }

  /** The turn was stopped or its chat archived: nothing waits any more. */
  withdraw(): void {
    if (this.wait !== undefined) this.paused(undefined);
    this.deaths = 0;
  }

  // ---- while it runs ------------------------------------------------------------------------

  /** The provider answered: whoever waited for it to be reachable may go. */
  answered(): void {
    const origin = harnessTraitsForModel(this.host.chatState.get(this.o.chatId)?.model).apiOrigin;
    if (origin !== undefined) this.host.availability.reachability.noteAnswer(origin);
  }

  /** The turn finished: whatever stopped this model on this account is lifted. */
  completed(): void {
    this.deaths = 0;
    this.went = undefined;
    const accountId = this.host.accounts.ranOn.get(this.key);
    if (accountId !== undefined)
      this.host.availability.worked(accountId, this.host.chatState.get(this.o.chatId)?.model);
  }

  /** The agent's process went. True when the turn is carried on by a new one, false when it has gone too often. */
  async died(exit: {
    code: number | null;
    signal: string | null;
    detail?: string;
  }): Promise<boolean> {
    if (++this.deaths < MAX_PROCESS_DEATHS) return true;
    this.deaths = 0;
    await this.o.refuse(
      new TurnRefused(
        'sdk_error',
        `The agent process exited (${exit.code ?? exit.signal ?? 'unknown'}) ${MAX_PROCESS_DEATHS} times in a row.${
          exit.detail === undefined ? '' : ` It said: ${exit.detail}`
        }`,
      ),
    );
    return false;
  }

  // ---- Q3 -----------------------------------------------------------------------------------

  /** Whether the failure just judged sends the turn round again; read once. */
  takeAgain(): boolean {
    const again = this.again;
    this.again = false;
    return again;
  }

  /** A turn that did not finish: handed to its owner, or ended and said. The error it ended with, if it did. */
  async judge(run: TurnRun, err: unknown): Promise<TurnError | undefined> {
    const { host } = this;
    const { chatId } = this.o;
    const chat = host.chatState.get(chatId);
    const ranOn = host.accounts.ranOn.get(this.key);
    const verdict = await judge(err, {
      model: chat?.model,
      ranOn,
      stopStated: host.turnControl.stated(chatId, run.track) !== undefined,
      historyFailure:
        host.events.historyFailure(chatId, run.track) ??
        (err instanceof HistoryWriteError ? err : undefined),
      availability: host.availability,
      ask: () => host.availability.canRun(this.request()),
      went: this.went ?? { kind: 'go', accountId: ranOn },
      session: {
        has: () =>
          run.track === undefined && host.branches.sessionOf(chatId, undefined) !== undefined,
        forget: () => {
          // The next input starts fresh (spec/04 § Resume).
          const cur = host.chatState.get(chatId);
          if (cur) {
            cur.sessionId = undefined;
            cur.status = 'errored';
          }
          host.metaStore.update(chatId, ({ sessionId: _drop, ...rest }) => ({
            ...rest,
            status: 'errored',
          }));
          host.startup.hydratedFromDisk.delete(chatId);
          host.specialThread.retireSession(chatId, {
            why: 'the provider could not resume its session',
          });
        },
      },
      rejected: (message) => {
        const traits = harnessTraitsForModel(chat?.model);
        const rejection = traits.credentialRejection!;
        host.events.emit({
          type: 'host.unauthenticated',
          hostId: host.opts.hostId,
          backendId: traits.backendId,
          reason: rejection.reason(message),
        });
        return { code: rejection.code, message: rejection.message(host.opts.hostId) };
      },
    });
    if (verdict.kind === 'quiet') return undefined;
    if (verdict.kind === 'again') {
      this.again = true;
      host.logger.warn(
        { chatId, track: run.track, err },
        'the turn did not finish: handed to its owner, asking again',
      );
      return undefined;
    }
    // What the turn had begun ends with it, before the end is said: the chat is not owed it when it is told.
    for (const e of this.o.ledger.in('started')) this.o.ledger.advance(e.uuid, 'cancelled');
    return this.say(run, verdict, err);
  }

  /** The turn ends with an error, written once: on the chat's status, or only on a side track. */
  private say(run: TurnRun, v: Extract<Verdict, { kind: 'ends' }>, err: unknown): TurnError {
    const { host } = this;
    const { chatId } = this.o;
    if (v.history !== undefined && !run.track) {
      host.reportHistoryFailure(chatId, v.history, run.userMessageSeq);
      return { code: v.code, message: v.message };
    }
    const traits = harnessTraitsForModel(host.chatState.get(chatId)?.model);
    const provider = providerErrorOf(traits.backendId, v.message);
    const event = {
      type: 'chat.error' as const,
      chatId,
      error: { code: v.code, message: v.message, ...(provider ? { provider } : {}) },
      seq: run.events.nextSeq(),
      ...(run.userMessageSeq !== undefined ? { causeSeq: run.userMessageSeq } : {}),
    };
    if (!this.o.side() && !v.idle) {
      const detail = { code: v.code, message: v.message, at: host.now() };
      host.chatState.setLastError(chatId, detail);
      host.metaStore.update(chatId, (m) => ({ ...m, lastError: detail, updatedAt: detail.at }));
      host.chatState.setActivity(chatId, 'errored');
      // Said on THIS frame, before the error: the server decides whether to notify on the edge into `errored`.
      host.emitState(chatId);
    }
    run.events.emit(event);
    host.logger.error(
      {
        chatId,
        track: run.track,
        err,
        code: v.code,
        ...(v.unclassified ? { unclassified: true, providerError: provider } : {}),
      },
      v.unclassified
        ? 'turn failed with no named cause (unclassified): find it and name it'
        : 'turn failed',
    );
    return {
      code: v.code,
      message: v.message,
      ...(provider ? { provider } : {}),
      ...(v.unclassified ? { unclassified: true } : {}),
    };
  }
}
