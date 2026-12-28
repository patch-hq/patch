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

/**
 * Most confined first. `auto` runs edits and commands unasked unless one looks risky, so it sits
 * above `acceptEdits`, which still asks before every command.
 */
export const PERMISSION_MODES_BY_CONFINEMENT: readonly PermissionMode[] = [
  'plan',
  'default',
  'acceptEdits',
  'auto',
  'bypassPermissions',
];

/** Whether `mode` leaves an agent more freedom than `than` does. */
export const isWiderMode = (mode: PermissionMode, than: PermissionMode): boolean =>
  PERMISSION_MODES_BY_CONFINEMENT.indexOf(mode) > PERMISSION_MODES_BY_CONFINEMENT.indexOf(than);
