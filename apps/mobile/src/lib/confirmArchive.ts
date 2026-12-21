import { archiveLosesGoal, type ChatRow } from '@patch/client';
import { confirmDestructive } from './dialogs';

/**
 * Runs `go` to toggle `row`'s archive: at once, or once the user confirms when
 * archiving would stop an open goal and its watches.
 */
export function confirmArchive(row: ChatRow, go: () => void): void {
  if (!archiveLosesGoal([row])) {
    go();
    return;
  }
  confirmDestructive({
    title: 'Archive with an open goal?',
    message: 'Archiving stops the goal and its watches.',
    action: 'Archive',
    onConfirm: go,
  });
}
