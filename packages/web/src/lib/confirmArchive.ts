import { goalSetOpen } from '@patch/wire';
import type { ChatRow } from '../stores/types.js';
import { useUiStore, type ConfirmOptions } from '../stores/uiStore.js';

const WARNING = 'Archiving stops the goal and its watches.';

/**
 * Whether to go ahead and archive `rows`. A chat with an open goal loses it and
 * its watches on archive, so the user is told: in `ask` when the caller already
 * confirms (a project or a selection), in a confirm of its own otherwise.
 */
export function confirmArchive(
  rows: readonly (ChatRow | undefined)[],
  ask?: ConfirmOptions,
): Promise<boolean> {
  const warn = rows.some((row) => goalSetOpen(row?.goalSet));
  const { confirm } = useUiStore.getState();
  if (ask) return confirm(warn ? { ...ask, message: `${ask.message} ${WARNING}` } : ask);
  if (!warn) return Promise.resolve(true);
  return confirm({
    title: 'Archive with an open goal?',
    message: WARNING,
    confirmLabel: 'Archive',
    danger: true,
  });
}
