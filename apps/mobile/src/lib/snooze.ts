// Phone-side snooze formats (spec/04 § Snooze): wake times sized for a row's timestamp slot.

import { formatWakeAt, isSnoozeUntilComplete } from '@patch/wire';
import { compactTime } from './compactTime';

/**
 * Wake time sized for a row's right-hand timestamp slot (`compactTime`);
 * "done" for a snooze until complete.
 */
export function formatWakeTimeCompact(at: number): string {
  return isSnoozeUntilComplete(at) ? formatWakeAt(at) : compactTime(at);
}
