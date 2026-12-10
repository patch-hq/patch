// The pieces a Providers account row is made of, shared by every provider:
// the order's labels, re-ranking, the one text form, the rank circle and the
// ⋯ menu. The accounts themselves are shared settings (spec/01 § Settings),
// changed on the server.

import React from 'react';
import { Text, View } from 'react-native';
import { fonts, radii, space, textMin, useTheme } from '../../lib/theme';
import { AnchoredMenu, type AnchoredMenuItem } from '../AnchoredMenu';
import { ButtonRow, Field, SettingsButton } from './ui';

/**
 * How long a connect/disconnect/add/reorder may wait for that host's
 * `host.account` report. The host's work is one local file write, so this
 * is a ceiling.
 */
export const CLAUDE_ACK_TIMEOUT_MS = 5_000;

/** `ids` with the one at `index` moved one place up (-1) or down (+1). */
export function moveAccount(ids: readonly string[], index: number, dir: -1 | 1): string[] {
  const next = [...ids];
  const to = index + dir;
  if (index < 0 || index >= next.length || to < 0 || to >= next.length) return next;
  const [moved] = next.splice(index, 1);
  next.splice(to, 0, moved as string);
  return next;
}

/** A field with its own Save and Cancel, for a name, a key or a token. `save` answers whether it took. */
export function TextEntry({
  testID,
  label,
  placeholder,
  submitLabel,
  initial = '',
  secure = false,
  save,
  onDone,
}: {
  testID: string;
  label: string;
  placeholder: string;
  submitLabel: string;
  initial?: string;
  secure?: boolean;
  save: (value: string) => Promise<boolean>;
  onDone: () => void;
}): React.ReactElement {
  const [value, setValue] = React.useState(initial);
  const [busy, setBusy] = React.useState(false);
  return (
    <View style={{ marginTop: space.sm, gap: space.sm }}>
      <Field
        testID={`${testID}-input`}
        accessibilityLabel={label}
        value={value}
        onChangeText={setValue}
        placeholder={placeholder}
        secureTextEntry={secure}
        autoCapitalize="none"
        autoFocus
      />
      <ButtonRow>
        <SettingsButton
          testID={`${testID}-cancel`}
          label="Cancel"
          variant="quiet"
          onPress={onDone}
        />
        <SettingsButton
          testID={`${testID}-submit`}
          label={busy ? 'Checking…' : submitLabel}
          disabled={busy || value.trim() === ''}
          onPress={() => {
            setBusy(true);
            void save(value.trim()).then((ok) => {
              setBusy(false);
              if (ok) onDone();
            });
          }}
        />
      </ButtonRow>
    </View>
  );
}

/** The rank circle. */
export function Rank({ n }: { n: number }): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      style={{
        width: 22,
        height: 22,
        borderRadius: radii.pill,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: colors.bgSoft,
      }}
    >
      <Text style={{ fontFamily: fonts.bodyBold, fontSize: textMin - 1, color: colors.ink3 }}>
        {n}
      </Text>
    </View>
  );
}

/** A button that opens a menu of actions: the ⋯ on an account, or Add account. */
export function ActionMenu({
  testID,
  label,
  text = '⋯',
  variant = 'ghost',
  items,
  onSelect,
}: {
  testID: string;
  /** What it is called to a screen reader. */
  label: string;
  text?: string;
  variant?: 'ghost' | 'primary' | 'quiet';
  items: AnchoredMenuItem[];
  onSelect: (id: string) => void;
}): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <SettingsButton
        testID={testID}
        label={text}
        variant={variant}
        accessibilityLabel={label}
        onPress={() => setOpen(true)}
      />
      <AnchoredMenu
        visible={open}
        items={items}
        onDismiss={() => setOpen(false)}
        onSelect={onSelect}
      />
    </>
  );
}

/** Move up / Move down for the account at `index` of `count`. */
export function moveItems(
  testIDPrefix: string,
  index: number,
  count: number,
  moving: boolean,
): AnchoredMenuItem[] {
  return [
    ...(index > 0
      ? [{ id: 'up', label: 'Move up', testID: `${testIDPrefix}-up`, disabled: moving }]
      : []),
    ...(index < count - 1
      ? [{ id: 'down', label: 'Move down', testID: `${testIDPrefix}-down`, disabled: moving }]
      : []),
  ];
}
