// The sound a native toast is shown with, per notification rung and kind.

export type NotifyPriority = 'silent' | 'normal' | 'urgent';

/**
 * macOS system sound an urgent toast plays instead of the default one (spec/09
 * § Reaching the user — urgent is normal with a more urgent sound).
 */
export const URGENT_TOAST_SOUND = 'Sosumi';

/** macOS system sound for a chat asking the user a question. */
export const QUESTION_TOAST_SOUND = 'Glass';

/** The sound options a toast of `priority` and `kind` is shown with. */
export function toastSound(
  priority: NotifyPriority | undefined,
  kind?: string,
): {
  silent: boolean;
  sound?: string;
} {
  if (priority === 'silent') return { silent: true };
  if (priority === 'urgent') return { silent: false, sound: URGENT_TOAST_SOUND };
  if (kind === 'ask') return { silent: false, sound: QUESTION_TOAST_SOUND };
  return { silent: false };
}
