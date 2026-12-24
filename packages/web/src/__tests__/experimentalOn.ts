import { EXPERIMENTAL_FEATURES, type ExperimentalFeatureKey } from '@patch/wire';

/** Every experimental feature switched on, bar the Inbox (which has always been a separate switch). */
export const EXPERIMENTAL_ON = Object.fromEntries(
  EXPERIMENTAL_FEATURES.filter((f) => f.key !== 'experimentalInbox').map((f) => [f.key, true]),
) as Partial<Record<ExperimentalFeatureKey, boolean>>;
