import { Alert } from 'react-native';
import { goalSetOpen } from '@patch/wire';
import type { ChatRow } from '../stores/types';

/**
 * Runs `go` to toggle `row`'s archive: at once, or once the user confirms when
 * archiving would stop an open goal and its watches.
 */
export function confirmArchive(row: ChatRow, go: () => void): void {
  if (row.status === 'archived' || !goalSetOpen(row.goalSet)) {
    go();
    return;
  }
  Alert.alert('Archive with an open goal?', 'Archiving stops the goal and its watches.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Archive', style: 'destructive', onPress: go },
  ]);
}
