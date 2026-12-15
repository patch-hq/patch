import { z } from 'zod';
import { DECISION_KINDS, DECISION_STATUSES, DecisionCardsInput } from '../decisions.js';
import { route } from './route.js';

const caller = { callerChatId: z.string().min(1) };

export const decide = route({
  method: 'POST',
  path: '/internal/decide',
  body: z.object({ cards: DecisionCardsInput, ...caller }).strict(),
  result: z.object({
    ok: z.boolean(),
    ids: z.array(z.string()),
    snoozed: z.boolean().optional(),
    note: z.string().optional(),
  }),
});

export const decisions = route({
  method: 'POST',
  path: '/internal/decisions',
  body: z.object({ withdraw: z.array(z.string().min(1)).max(50).optional(), ...caller }).strict(),
  result: z.object({
    decisions: z.array(
      z.object({
        id: z.string(),
        kind: z.enum(DECISION_KINDS),
        title: z.string(),
        status: z.enum(DECISION_STATUSES),
        createdAt: z.string(),
        settledAt: z.string().optional(),
        answer: z.string().optional(),
      }),
    ),
    notOpen: z.array(z.string()).optional(),
  }),
});
