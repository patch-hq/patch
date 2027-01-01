// The one list of what an agent may be asked about: each request's group, words and values (spec/10 § Agent access).

import { z } from 'zod';
import type { RequestDef } from '../define.js';
import { ACCOUNT_REQUESTS } from './account.js';
import { CHAT_REQUESTS } from './chats.js';
import { COMPUTER_REQUESTS } from './computers.js';
import { FILE_REQUESTS } from './files.js';
import { JOB_REQUESTS } from './jobs.js';
import { SCREEN_REQUESTS } from './screen.js';

export const REQUESTS = {
  ...FILE_REQUESTS,
  ...SCREEN_REQUESTS,
  ...CHAT_REQUESTS,
  ...JOB_REQUESTS,
  ...COMPUTER_REQUESTS,
  ...ACCOUNT_REQUESTS,
} as const satisfies Record<string, RequestDef>;

export type RequestId = keyof typeof REQUESTS;
export const REQUEST_IDS = Object.keys(REQUESTS) as RequestId[];
/** Typed by name so that the events which hold it stay short to declare. */
export const RequestIdSchema: z.ZodType<RequestId> = z.enum(
  REQUEST_IDS as [RequestId, ...RequestId[]],
);

/** One thing an agent asks to do: a request and what it would be done to. */
export const Use = z.object({ request: RequestIdSchema, subject: z.unknown() }).strict();
export type Use = z.infer<typeof Use>;
