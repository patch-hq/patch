import { z } from 'zod';
import { EXPERIMENTAL_FEATURES, type ExperimentalFeatureKey } from '../events.js';
import { route } from './route.js';

export const ExperimentalFeatureSchema = z.enum(
  EXPERIMENTAL_FEATURES.map((f) => f.key) as [ExperimentalFeatureKey, ...ExperimentalFeatureKey[]],
);

const ExperimentalState = z.object({
  features: z.array(
    z.object({
      key: ExperimentalFeatureSchema,
      label: z.string(),
      description: z.string(),
      enabled: z.boolean(),
    }),
  ),
});

export const experimentalList = route({
  method: 'GET',
  path: '/internal/experimental',
  result: ExperimentalState,
});

export const experimentalSet = route({
  method: 'POST',
  path: '/internal/experimental',
  body: z.object({ feature: ExperimentalFeatureSchema, enabled: z.boolean() }).strict(),
  result: ExperimentalState,
});
