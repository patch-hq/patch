import { z } from 'zod';
import {
  DECISION_KINDS,
  DECISION_LIMITS,
  DECISION_STATUSES,
  DecisionCardsInput,
  FEATURE_OFFER_KEYS,
} from '../decisions.js';
import { route } from './route.js';

const caller = { callerChatId: z.string().min(1) };

export const decide = route({
  method: 'POST',
  path: '/internal/decide',
  body: z.object({ cards: DecisionCardsInput, ...caller }).strict(),
  result: z.object({
    ok: z.boolean(),
    ids: z.array(z.string()),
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
        items: z
          .array(
            z.object({
              id: z.string(),
              text: z.string(),
              state: z.enum(['open', 'ticked', 'withdrawn']),
            }),
          )
          .optional(),
      }),
    ),
    notOpen: z.array(z.string()).optional(),
  }),
});

/** `patch_offer_feature`: offer the user a switched-off feature as a Turn on / Not now card (spec/09 § Offering a feature that is off). */
export const offerFeature = route({
  method: 'POST',
  path: '/internal/offer_feature',
  body: z
    .object({
      feature: z.enum(FEATURE_OFFER_KEYS),
      reason: z.string().min(1).max(DECISION_LIMITS.context),
      ...caller,
    })
    .strict(),
  result: z.object({
    ok: z.boolean(),
    /** The card posted, absent when the feature is already on. */
    id: z.string().optional(),
    alreadyOn: z.boolean().optional(),
  }),
});
