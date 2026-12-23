import { z } from 'zod';
import { route } from './route.js';

// What a goal's judge chat calls (spec/04 § Goals). The host finds the working chat and the goal
// from the calling judge chat, so a call can only ever reach the chat it judges.

const JudgeSearchBody = z.object({ query: z.string().min(1) }).strict();

const JudgeReadBody = z
  .object({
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
  result: answer,
});
