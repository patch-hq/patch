import type { NotifyPriority } from './events.js';

/**
 * Whether a device shows a notification it was sent. Each device knows whether
 * it is showing the notification's chat in front of the user; an urgent one is
 * shown regardless.
 */
export function shouldShowNotification(
  priority: NotifyPriority | undefined,
  chatOnScreen: boolean,
): boolean {
  return priority === 'urgent' || !chatOnScreen;
}
