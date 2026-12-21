import { z } from 'zod';
import { route } from './route.js';

// What a goal's judge chat calls (spec/04 § Goals). `chatId` is the judge chat's own: the host finds
// the working chat and the goal from it, so a call can only ever reach the chat it judges.

const judgeCaller = z.object({ chatId: z.string().min(1) });

const JudgeSearchBody = judgeCaller.extend({ query: z.string().min(1) }).strict();

const JudgeReadBody = judgeCaller
  .extend({
    fromSeq: z.number().int().nonnegative(),
    limit: z.number().int().positive().optional(),
  })
  .strict();

const answer = z.object({ ok: z.boolean() }).passthrough();

export const judgeSearch = route({
  method: 'POST',
  path: '/internal/judge/search',
  body: JudgeSearchBody,
  result: answer,
});

export const judgeRead = route({
  method: 'POST',
  path: '/internal/judge/read',
  body: JudgeReadBody,
  result: answer,
});

export const judgeStatus = route({
  method: 'GET',
  path: '/internal/judge/status',
  query: judgeCaller,
  result: answer,
});
