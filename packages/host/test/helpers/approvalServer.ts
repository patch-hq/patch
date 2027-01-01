import { cardOf, levelsOf, type Use } from '@patch/wire/access';
import type { ServerApiAnswer, ServerApiCall } from '../../src/accountsClient.js';

interface Held {
  id: string;
  key: string;
  state: 'waiting' | 'approved' | 'denied' | 'used';
}

/**
 * The server's half of an approval, as far as a host sees it: one id for identical requests that are waiting,
 * and one use of each. `server/test` covers the real one.
 */
export class ApprovalServer {
  readonly calls: ServerApiCall[] = [];
  readonly cancelled: string[] = [];
  readonly held = new Map<string, Held>();
  /** Answered instead of everything, when set. */
  down: (() => ServerApiAnswer) | undefined;

  /** The person's answer, which the server reads off the surface's own frame. */
  answer(id: string, state: 'approved' | 'denied'): void {
    this.held.get(id)!.state = state;
  }

  request = async (call: ServerApiCall): Promise<ServerApiAnswer> => {
    this.calls.push(call);
    if (this.down) return this.down();
    if (call.path === '/api/permissions/cancel') {
      const { approvalId } = call.body as { approvalId: string };
      this.cancelled.push(approvalId);
      this.held.delete(approvalId);
      return { status: 200, body: { ok: true } };
    }
    const { approvalId, ...request } = call.body as {
      chatId: string;
      uses: Use[];
      approvalId?: string;
    };
    const key = JSON.stringify(request);
    const spent = [...this.held.values()].find((h) => h.key === key && h.state === 'approved');
    if (spent && (approvalId === undefined || approvalId === spent.id)) {
      spent.state = 'used';
      return { status: 200, body: { ok: true } };
    }
    if (approvalId !== undefined) {
      const used = this.held.get(approvalId)?.state === 'used';
      const error = used ? 'approval_used' : 'approval_not_given';
      return { status: 403, body: { error, message: `Refused: ${error}` } };
    }
    let open = [...this.held.values()].find((h) => h.key === key && h.state === 'waiting');
    if (!open) {
      open = {
        id: `approval-${this.held.size + this.cancelled.length + 1}`,
        key,
        state: 'waiting',
      };
      this.held.set(open.id, open);
    }
    return { status: 403, body: needs(open.id, request.uses[0]!) };
  };
}

const NONE = { chat: () => undefined, computer: () => undefined, account: () => undefined };

/** What the server answers a request that needs a person. */
export const needs = (approvalId: string, use: Use) => ({
  error: 'approval_required',
  approvalId,
  card: cardOf([use], NONE),
  levels: levelsOf([use], { restricted: false, job: false }),
});
