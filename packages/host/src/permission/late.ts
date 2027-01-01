// An allowed request of Patch's own whose call has gone: the host runs it once, as that chat, and tells the
// chat what came of it in a Permission line. This is the only writer of that line, and the only user of the
// caller that runs it.

import {
  NOT_RUN,
  permissionLineOf,
  permissionLinePrompt,
  type PermissionLine,
} from '@patch/wire/access';
import { ASK_USER_QUESTION } from '../chat/permissionPolicy.js';
import type { OpenRequest, PermissionResult, Run } from './kept.js';

/** What a Permission line is recorded under, so that a second copy of it is never taken for a new message. */
export const PERMISSION_ID = 'permission:';
export const QUESTION_ID = 'question:';

/** A request that did not finish may have run: this is what the agent is told of one whose outcome is not known. */
const UNKNOWN_STATUS = 504;

export interface LateDeps {
  /** Runs `run` through the control app, in this process, as `chatId`: the one way to that route without a socket. */
  inject(
    as: { chatId: string; restricted: boolean; approvalId: string },
    run: Run,
  ): Promise<{ status: number; body: unknown }>;
  /** Tells the chat `text` as a turn of Patch's, under `localId`, which a repeat of is never run again. */
  say(chatId: string, localId: string, text: string): void;
  /** Records the line as a turn Patch started, under `localId`, which a repeat of is never run again. */
  record(chatId: string, localId: string, line: ReturnType<typeof permissionLineOf>): void;
  /** What renders a prompt of the catalogue. */
  render(id: string, slots: Record<string, string>): string;
  restrictedNow(chatId: string): boolean;
  /** The approval will not be used. */
  cancel(approvalId: string): void;
}

/** What a request's line says of it; `result` is what it returned. */
export function lineText(
  render: LateDeps['render'],
  line: PermissionLine,
  result?: string,
): string {
  const { id, slots } = permissionLinePrompt(line, result);
  return render(id, slots);
}

const wordsOf = (body: unknown): string => {
  const said = (body as { message?: unknown } | null)?.message;
  return typeof said === 'string' ? said : JSON.stringify(body);
};

export class LateRuns {
  constructor(private readonly d: LateDeps) {}

  /**
   * Settle a request nothing waits on. `started` is called just before the request is acted on, so that a
   * restart finding it run no second time; `finished` after the chat was told.
   */
  async settle(
    held: OpenRequest,
    answer: PermissionResult,
    { started, finished }: { started: () => void; finished: () => void },
  ): Promise<void> {
    const { requestId, request } = held.ev;
    const chatId = held.heldBy;
    const title = request.sensitive?.title ?? request.tool;
    const level = held.level;
    const tell = (line: PermissionLine, result?: string): void => {
      this.d.record(
        chatId,
        `${PERMISSION_ID}${requestId}`,
        permissionLineOf(line, lineText(this.d.render, line, result)),
      );
      finished();
    };
    if (request.tool === ASK_USER_QUESTION && answer.by === 'expiry') {
      // Its window ran out with no call waiting: the chat is told what a waiting call would have been.
      const said = answer.denyMessage ?? held.expiredMessage;
      if (said === undefined) throw new Error('a question ran out with nothing to tell the chat');
      this.d.say(chatId, `${QUESTION_ID}${requestId}`, said);
      finished();
      return;
    }
    if (answer.by !== 'user') {
      this.d.cancel(requestId);
      finished();
      return;
    }
    if (request.tool === ASK_USER_QUESTION) {
      // A question has no Permission line: the chat is told what the person said, as what answers it.
      const picked = answer.updatedInput?.['answers'];
      if (answer.approve && (picked === null || typeof picked !== 'object'))
        throw new Error('a question was answered with no answers');
      this.d.say(
        chatId,
        `${QUESTION_ID}${requestId}`,
        answer.approve
          ? this.d.render('agent.question-answered', {
              answers: Object.entries(picked as Record<string, unknown>)
                .map(([q, a]) => `${q}: ${String(a)}`)
                .join('\n'),
            })
          : this.d.render('agent.question-declined', {}),
      );
      finished();
      return;
    }
    if (!answer.approve) {
      tell({
        requestId,
        title,
        outcome: 'denied',
        ran: 'no',
        ...(answer.denyMessage !== undefined ? { reason: answer.denyMessage } : {}),
      });
      return;
    }
    // An agent's tool, allowed after its process was ended: the fresh turn this line starts asks again, and is let through.
    if (held.carried !== undefined) {
      tell({
        requestId,
        title,
        outcome: 'allowed',
        ...(level !== undefined ? { level } : {}),
        ran: 'no',
      });
      return;
    }
    // A restart found it under way: it may have run, and is not run again.
    if (held.running) {
      tell({
        requestId,
        title,
        outcome: 'allowed',
        ...(level !== undefined ? { level } : {}),
        ran: 'unknown',
      });
      return;
    }
    const { run } = held;
    if (!run) {
      this.d.cancel(requestId);
      finished();
      return;
    }
    const allowed = {
      requestId,
      title,
      outcome: 'allowed',
      ...(level !== undefined ? { level } : {}),
    } as const;
    if (run.aimed) {
      tell({ ...allowed, ran: 'no', reason: NOT_RUN.aimed });
      return;
    }
    started();
    try {
      const as = {
        chatId,
        restricted: run.restricted || this.d.restrictedNow(chatId),
        approvalId: requestId,
      };
      const { status, body } = await this.d.inject(as, run);
      if (status < 400) {
        tell({ ...allowed, ran: 'yes' }, typeof body === 'string' ? body : JSON.stringify(body));
      } else if ((body as { error?: unknown } | null)?.error === 'approval_signed_out') {
        tell({ ...allowed, ran: 'no', reason: NOT_RUN.signedOut });
      } else {
        tell({
          ...allowed,
          ran: status === UNKNOWN_STATUS ? 'unknown' : 'no',
          ...(status === UNKNOWN_STATUS ? {} : { reason: wordsOf(body) }),
        });
      }
    } catch {
      tell({ ...allowed, ran: 'unknown' });
    }
  }
}
