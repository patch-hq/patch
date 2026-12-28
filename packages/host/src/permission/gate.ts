// The one way an agent's request that needs a person's leave gets it, whether the server runs the request or
// this host does. The server decides and holds the answer; this draws the card, waits, and asks again once.

import {
  SENSITIVE_ANSWERED_LATE_PROMPT,
  SENSITIVE_DENIAL_PROMPTS,
  type ApprovalRequired,
  type PermissionCheckBody,
  type SensitiveRefusal,
} from '@patch/wire';
import type { ServerApiRpc } from '../accountsClient.js';
import type { ChatPermissions, PermissionResult } from '../chat/permissions.js';
import { askServer } from '../control/errors.js';
import { Refusal, refuse } from '../control/refusal.js';
import { prompts } from '../promptStore.js';
import { ApprovalNeeded, SensitiveRefused, type Asking } from './asking.js';
import type { OpenCards } from './openCards.js';
import { digestOf, type Work } from './work.js';

const CHECK_PATH = '/api/permissions/check';

export interface ApprovalGateDeps {
  permissions: Pick<ChatPermissions, 'ask'>;
  serverApi: ServerApiRpc;
  cards: Pick<OpenCards, 'opened' | 'answered' | 'cancel' | 'settle'>;
  /** Whether outside content started what the chat does now, from this host's own record. */
  isRestricted: (chatId: string) => boolean;
  /** What a subagent is called, for a card shown on its parent; undefined for any other chat. */
  subagentLabel: (chatId: string) => string | undefined;
  /** Aborted when the chat's running turn is ended. */
  turnSignal: (chatId: string) => AbortSignal | undefined;
  /** A message to the chat from Patch itself. */
  tell: (chatId: string, message: string) => void;
}

export interface GateOptions {
  /** Aborted when whoever sent the request is no longer there to be answered. */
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
  constructor(private readonly d: ApprovalGateDeps) {}

  /**
   * `attempt`, and again with the approval if the server says a person must be asked. The two are the same
   * request: the server spends an approval only on what was approved.
   */
  async withApproval<T>(
    chatId: string,
    attempt: (asking: Asking) => Promise<T>,
    { left, onApproved }: GateOptions = {},
  ): Promise<T> {
    await this.d.cards.settle();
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
      this.d.cards.cancel(err.need.approvalId);
      throw refused('approval_not_given', need.card.title);
    }
  }

  /** Runs `work` once the server says this chat may, unless the turn that asked was ended meanwhile. */
  async run<T>(chatId: string, work: Work<T>, options: GateOptions = {}): Promise<T> {
    const askedBy = this.d.subagentLabel(chatId);
    const [first, ...rest] = work.uses.map((use) =>
      askedBy === undefined ? use : { ...use, askedBy },
    );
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
      throw refuse(
        409,
        'server_too_old',
        'The Patch server is too old to be asked whether this is allowed. It needs updating. Nothing ran.',
      );
    }
  }

  /** Resolves when the person approved and somebody is still there to have the answer. */
  private async askPerson(
    chatId: string,
    { approvalId, card }: ApprovalRequired,
    left: AbortSignal | undefined,
  ): Promise<void> {
    this.d.cards.opened(approvalId);
    const answer = await this.d.permissions.ask(chatId, approvalId, card);
    if (answer.by === 'user') this.d.cards.answered(approvalId);
    else this.d.cards.cancel(approvalId);
    if (!answer.approve) throw notApproved(answer, card.title);
    if (!left?.aborted) return;
    this.d.tell(chatId, prompts.render(SENSITIVE_ANSWERED_LATE_PROMPT, { action: card.title }));
    throw refuse(
      409,
      'caller_gone',
      'The call that asked ended before the answer came. Nothing ran.',
    );
  }
}

const refused = (error: SensitiveRefusal['error'], action: string): SensitiveRefused =>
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
