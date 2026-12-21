// Option lists shared by several entries.

import { PERMISSION_MODE_COPY } from '../permissionModeCopy.js';
import { hourLabel } from '../snooze-format.js';
import type { PermissionMode } from '../events.js';

/** The permission modes in the order Settings lists them. */
export const SETTINGS_PERMISSION_MODES = [
  'auto',
  'default',
  'acceptEdits',
  'bypassPermissions',
  'plan',
] as const satisfies readonly PermissionMode[];

export const permissionModeOptions = SETTINGS_PERMISSION_MODES.map((value) => ({
  value,
  label: PERMISSION_MODE_COPY[value].label,
  hint: PERMISSION_MODE_COPY[value].hint,
}));

/** Every hour of the day, as "07:00 (morning)". */
export const hourOptions = Array.from({ length: 24 }, (_, value) => ({
  value,
  label: `${String(value).padStart(2, '0')}:00 (${hourLabel(value)})`,
}));

/** `5 min`, `2 h`, `a day`. */
export function minutesLabel(minutes: number): string {
  if (minutes < 60 || minutes % 60 !== 0) return `${minutes} min`;
  const hours = minutes / 60;
  return hours === 24 ? 'a day' : `${hours} h`;
}

/** Off for zero, otherwise a count of `unit`. */
export function offOrCount(unit: string): (n: number) => string {
  return (n) => (n === 0 ? 'Off' : `${n} ${unit}`);
}
