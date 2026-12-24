import { z } from 'zod';
import { route } from './route.js';

// What a goal's judge chat calls (spec/04 § Goals). The host finds the working chat from the
// calling judge chat, so a call can only ever reach the chat it judges.

const answer = z.object({ ok: z.boolean() }).passthrough();

export const judgeStatus = route({
  method: 'GET',
  path: '/internal/judge/status',
  result: answer,
});
