import { EXPERIMENTAL_FEATURES, type ExperimentalFeatureKey } from '@patch/wire';

/** Every experimental feature switched on, bar Inbox and Triage (which have always been separate switches). */
export const EXPERIMENTAL_ON = Object.fromEntries(
  EXPERIMENTAL_FEATURES.filter(
    (f) => f.key !== 'experimentalInbox' && f.key !== 'experimentalTriage',
  ).map((f) => [f.key, true]),
) as Partial<Record<ExperimentalFeatureKey, boolean>>;
