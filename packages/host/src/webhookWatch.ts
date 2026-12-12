import { randomBytes } from 'node:crypto';
import { parseDelayMs } from '@patch/wire';
import type { JobCreateBody } from './jobs-interface.js';

const DEFAULT_MESSAGE = 'A webhook you are watching fired.';

export interface WebhookWatchRequest {
  chatId: string;
  /** JSONata over `{ payload, now }`; omitted delivers everything. */
  filter?: string | undefined;
  /** What the delivered turn says before the payload. */
  message?: string | undefined;
  /** Stop watching at this time (ISO 8601). At most one of `until` / `for`. */
  until?: string | undefined;
  /** Stop watching after this long ("2h", "90m", or seconds). */
  for?: string | number | undefined;
}

/** The job a chat's watch is, the secret of its hook, and when the watch ends. Throws when the request cannot be a watch. */
export function planWebhookWatch(req: WebhookWatchRequest): {
  job: JobCreateBody;
  secret: string;
  expiresAt?: number;
} {
  if (req.until !== undefined && req.for !== undefined) {
    throw new Error('give at most one of `until` and `for`');
  }
  let expiresAt: number | undefined;
  if (req.until !== undefined) {
    expiresAt = Date.parse(req.until);
    if (Number.isNaN(expiresAt)) throw new Error('`until` is not a valid ISO 8601 time');
  } else if (req.for !== undefined) {
    expiresAt = Date.now() + parseDelayMs(req.for);
  }
  if (expiresAt !== undefined && expiresAt <= Date.now()) {
    throw new Error('the watch would already have expired');
  }
  const secret = randomBytes(24).toString('hex');
  const job: JobCreateBody = {
    name: `Watch for ${req.chatId}`,
    trigger: {
      type: 'webhook',
      check: { type: 'token', from: { in: 'header', name: 'authorization' }, prefix: 'Bearer ' },
      secret,
    },
    ...(req.filter !== undefined ? { filter: req.filter } : {}),
    action: {
      type: 'message',
      chatId: req.chatId,
      prompt: req.message ?? DEFAULT_MESSAGE,
      includePayload: true,
    },
    ownerChatId: req.chatId,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  };
  return {
    job,
    secret,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  };
}
