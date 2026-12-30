// A dialog that asks for a name: a new file or folder, or a rename (spec/15 § Files).

import React from 'react';
import { Text, TextInput } from 'react-native';
import { Dialog } from '../ui/Dialog';
import { SheetActions, SheetButton } from '../ui/SheetActions';
import { SheetHeader } from '../ui/SheetHeader';
import { radii, space, typography, useTheme } from '../../lib/theme';

/** `submit` rejects with why it could not be done; the dialog shows it and stays open. */
export function NameDialog({
  testID,
  title,
  action,
  initial,
  renaming = false,
  blocked = false,
  label,
  children,
  onSubmit,
  onClose,
}: {
  testID: string;
  title: string;
  action: string;
  initial: string;
  /** `initial` is the name it has now, so it is not an answer. */
  renaming?: boolean;
  /** Something else the dialog asks for is still missing. */
  blocked?: boolean;
  /** Over the name, for a dialog that asks for more than one thing. */
  label?: string;
  /** What else it asks for, under the name. */
  children?: React.ReactNode;
  onSubmit(name: string): Promise<void>;
  onClose(): void;
}): React.ReactElement {
  const colors = useTheme();
  const [name, setName] = React.useState(initial);
  const [error, setError] = React.useState<string | null>(null);
  const bad = name.trim() === '' || name.includes('/') || (renaming && name === initial) || blocked;
  return (
    <Dialog testID={testID} onClose={onClose}>
      <SheetHeader title={title} />
      {label ? <Text style={{ ...typography.meta, color: colors.ink2 }}>{label}</Text> : null}
      <TextInput
        testID={`${testID}-input`}
        value={name}
        onChangeText={(text) => {
          setName(text);
          setError(null);
        }}
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        selectTextOnFocus
        style={{
          ...typography.body,
          color: colors.ink,
          borderWidth: 1,
          borderColor: colors.divider,
          borderRadius: radii.md,
          padding: space.md,
        }}
      />
      {error ? <Text style={{ ...typography.meta, color: colors.red }}>{error}</Text> : null}
      {children}
      <SheetActions>
        <SheetButton label="Cancel" onPress={onClose} />
        <SheetButton
          label={action}
          primary
          testID={`${testID}-submit`}
          disabled={bad}
          onPress={() =>
            void onSubmit(name.trim()).then(onClose, (err: unknown) =>
              setError(err instanceof Error ? err.message : String(err)),
            )
          }
        />
      </SheetActions>
    </Dialog>
  );
}
