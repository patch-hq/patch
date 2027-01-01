// The one way an agent's request that needs a person's leave gets it, whether the server runs the request or
// this host does. The server decides and holds the answer; this draws the card, waits, and asks again once.

import {
  SENSITIVE_ANSWERED_LATE_PROMPT,
  SENSITIVE_DENIAL_PROMPTS,
  SENSITIVE_WAITING_PROMPT,
  type ApprovalRequired,
  type PermissionCheckBody,
  type SensitiveRefusal,
} from '@patch/wire';
import type { ServerApiRpc } from '../accountsClient.js';
import type { ChatPermissions, Unheard } from './open.js';
import type { PermissionResult } from './kept.js';
import { askServer } from '../control/errors.js';
import { Refusal, refuse } from '../control/refusal.js';
import { prompts } from '../promptStore.js';
import { ApprovalNeeded, SensitiveRefused, serverTooOld, type Asking } from './asking.js';
import type { OwedCancels } from './owedCancels.js';
import { digestOf, type Work } from './work.js';

const CHECK_PATH = '/api/permissions/check';

export interface ApprovalGateDeps {
  permissions: Pick<ChatPermissions, 'ask' | 'onUnheard'>;
  serverApi: ServerApiRpc;
  cancels: Pick<OwedCancels, 'cancel' | 'settle'>;
  /** Whether outside content started what the chat does now, from this host's own record. */
  isRestricted: (chatId: string) => boolean;
  /** Aborted when the chat's running turn is ended. */
  turnSignal: (chatId: string) => AbortSignal | undefined;
  /** A message to the chat from Patch itself. */
  tell: (chatId: string, message: string) => void;
}

export interface GateOptions {
  /** Aborted when whoever sent the request does not stay for the answer: the chat is sent it instead. */
  left?: AbortSignal | undefined;
  /** Told when a person approved, just before their approval is spent. */
  onApproved?: () => void;
}

/**
 * A failure after an approval was spent, answered as a call that may have run (504): the caller's tools
 * repeat any other server failure by themselves, and each repeat would ask the person again.
 */
export function spentFailure(err: unknown): unknown {
  if (!(err instanceof Refusal)) return refuse(504, 'internal_error', err);
  return err.status < 500 ? err : new Refusal(504, err.body, err.headers);
}

export class ApprovalGate {
  constructor(private readonly d: ApprovalGateDeps) {
    d.permissions.onUnheard((request, answer) => this.unheard(request, answer));
  }

  /**
   * `attempt`, and again with the approval if the server says a person must be asked. The two are the same
   * request: the server spends an approval only on what was approved.
   */
  async withApproval<T>(
    chatId: string,
    attempt: (asking: Asking) => Promise<T>,
    { left, onApproved }: GateOptions = {},
  ): Promise<T> {
    await this.d.cancels.settle();
    const asking: Asking = this.d.isRestricted(chatId) ? { restricted: true } : {};
    let need: ApprovalRequired;
    try {
      return await attempt(asking);
    } catch (err) {
      if (!(err instanceof ApprovalNeeded)) throw err;
      need = err.need;
    }
    await this.askPerson(chatId, need, left);
    onApproved?.();
    try {
      return await attempt({ ...asking, approvalId: need.approvalId });
    } catch (err) {
      if (!(err instanceof ApprovalNeeded)) throw err;
      this.d.cancels.cancel(err.need.approvalId);
      throw refused('approval_not_given', need.card.title);
    }
  }

  /** Runs `work` once the server says this chat may, unless the turn that asked was ended meanwhile. */
  async run<T>(chatId: string, work: Work<T>, options: GateOptions = {}): Promise<T> {
    const [first, ...rest] = work.uses;
    if (first === undefined) return work.run();
    const turn = this.d.turnSignal(chatId);
    const digest = digestOf(work);
    let approved = false;
    await this.withApproval(
      chatId,
      (asking) => this.check({ chatId, uses: [first, ...rest], digest, ...asking }),
      { ...options, onApproved: () => (approved = true) },
    );
    if (turn?.aborted) throw refuse(409, 'stopped', prompts.text('denial.permission-stopped'));
    try {
      return await work.run();
    } catch (err) {
      throw approved ? spentFailure(err) : err;
    }
  }

  private async check(body: PermissionCheckBody): Promise<void> {
    try {
      await askServer(this.d.serverApi, { method: 'POST', path: CHECK_PATH, body });
    } catch (err) {
      if (!(err instanceof Refusal) || err.status !== 404) throw err;
      throw serverTooOld();
    }
  }

  /** Resolves when the person approved. */
  private async askPerson(
    chatId: string,
    { approvalId, card }: ApprovalRequired,
    left: AbortSignal | undefined,
  ): Promise<void> {
    const answer = await this.d.permissions.ask(chatId, approvalId, card, left);
    if (answer === undefined) {
      throw refuse(
        409,
        'approval_waiting',
        prompts.render(SENSITIVE_WAITING_PROMPT, { action: card.title }),
      );
    }
    if (answer.by !== 'user') this.d.cancels.cancel(approvalId);
    if (!answer.approve) throw notApproved(answer, card.title);
  }

  /** The call that asked ended, or a restart took it, before the card was settled: the chat is told what the person said. */
  private unheard(
    { chatId, requestId, action, sensitive }: Unheard,
    answer: PermissionResult,
  ): void {
    if (answer.by !== 'user') {
      if (sensitive) this.d.cancels.cancel(requestId);
      return;
    }
    this.d.tell(
      chatId,
      answer.approve
        ? prompts.render(SENSITIVE_ANSWERED_LATE_PROMPT, { action })
        : notApproved(answer, action).message,
    );
  }
}

export const refused = (error: SensitiveRefusal['error'], action: string): SensitiveRefused =>
  new SensitiveRefused({
    error,
    message: prompts.render(SENSITIVE_DENIAL_PROMPTS[error], { action }),
  });

function notApproved(answer: PermissionResult, action: string): Refusal {
  switch (answer.by) {
    case 'expiry':
      return new SensitiveRefused({
        error: 'approval_expired',
        message: prompts.text(SENSITIVE_DENIAL_PROMPTS.approval_expired),
      });
    case 'cancelled':
      return refuse(409, 'stopped', answer.denyMessage);
    case 'user': {
      const said = refused('approval_denied', action);
      return answer.denyMessage === undefined
        ? said
        : new SensitiveRefused({
            error: 'approval_denied',
            message: `${said.message}\n\n${answer.denyMessage}`,
          });
    }
  }
}
