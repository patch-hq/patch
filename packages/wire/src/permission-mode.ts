import { z } from 'zod';

/**
 * The Claude Code permission modes Patch offers, taken as-is (spec/02 §
 * Permission mode). Patch adds no mode of its own — a value outside this set is
 * a validation failure naming the offending value, never coerced to the
 * default. `dontAsk` is deliberately absent: with no interactive prompt channel
 * it is indistinguishable from `default`, so offering both would be a choice
 * without a consequence.
 */
export const PermissionMode = z.enum([
  'auto',
  'default',
  'acceptEdits',
  'bypassPermissions',
  'plan',
]);
export type PermissionMode = z.infer<typeof PermissionMode>;
