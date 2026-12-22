// What the app says through a system dialog: a failure, a notice, and a question before
// something that cannot be undone. Wording and presentation live here and nowhere else.
import { Alert } from 'react-native';
import { errorCopy, type FailedVerb } from '@patch/wire';
import { useUiStore } from '../stores/uiStore';

/** A "Revoke failed" toast carrying the error's own message. */
export function reportFailure(what: FailedVerb, error: unknown): void {
  useUiStore
    .getState()
    .pushError(errorCopy.failed(what), { detail: error instanceof Error ? error : String(error) });
}

/** A fact the user should know, with no choice to make. */
export function inform(title: string, message?: string): void {
  Alert.alert(title, message);
}

/** Ask before `action` runs `onConfirm`; the cancel button does nothing. */
export function confirmDestructive({
  title,
  message,
  action,
  cancel = 'Cancel',
  onConfirm,
}: {
  title: string;
  message?: string;
  /** The button that goes ahead: "Delete", "Remove", "Revoke", "Discard". */
  action: string;
  /** The button that backs out, when "Cancel" would be unclear: "Keep editing". */
  cancel?: string;
  onConfirm: () => void;
}): void {
  Alert.alert(title, message, [
    { text: cancel, style: 'cancel' },
    { text: action, style: 'destructive', onPress: onConfirm },
  ]);
}

/** A question whose answer is awaited; dismissing the dialog answers no. */
export function confirm(title: string, action: string, message?: string): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert(
      title,
      message,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: action, onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
}
