// The small controls the job form is built from: a labelled field, a text box, a switch row, and the
// message that sits under a field that has a problem.

import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import type { FieldKey } from '@patch/client';
import { fieldHeight, fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';
import { ToggleSwitch } from '../settings/ui';
import { useForm } from './formContext';

/** The page's section headings: When, What, Instructions. */
export function Heading({ children }: { children: React.ReactNode }): React.ReactElement {
  const colors = useTheme();
  return (
    <Text
      style={{
        ...typography.title,
        color: colors.ink,
        marginTop: space.xl,
        marginBottom: space.md,
      }}
    >
      {children}
    </Text>
  );
}

/** The quiet heading of a group inside More options. */
export function Group({ children }: { children: React.ReactNode }): React.ReactElement {
  const colors = useTheme();
  return (
    <Text
      style={{
        ...typography.groupHeader,
        color: colors.ink,
        marginTop: space.lg,
        marginBottom: space.md,
      }}
    >
      {children}
    </Text>
  );
}

/** A problem in the server's or the form's own words, in red under its field. */
export function Problem({ children }: { children: React.ReactNode }): React.ReactElement {
  const colors = useTheme();
  return (
    <Text style={{ ...typography.meta, color: colors.red, marginTop: space.xs }}>{children}</Text>
  );
}

/**
 * A label over a control, and the problem of `field` under it. The field registers where it sits so
 * a failed save can scroll to the first problem.
 */
export function Field({
  label,
  field,
  children,
}: {
  label?: string;
  field?: FieldKey | FieldKey[];
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  const form = useForm();
  const keys = field === undefined ? [] : Array.isArray(field) ? field : [field];
  const shown = keys.map((k) => form.problems[k]).filter((p): p is string => p !== undefined);
  const first = keys[0];
  return (
    <View
      ref={(node) => {
        if (first !== undefined) for (const k of keys) form.place(k, node);
      }}
      // A plain wrapper is flattened away on Android and then cannot be measured to scroll to.
      collapsable={false}
      style={{ marginBottom: space.lg }}
    >
      {label ? (
        <Text style={{ ...typography.meta, color: colors.ink3, marginBottom: space.xs }}>
          {label}
        </Text>
      ) : null}
      {children}
      {shown.map((p, i) => (
        <Problem key={i}>{p}</Problem>
      ))}
    </View>
  );
}

export function Input(props: React.ComponentProps<typeof TextInput>): React.ReactElement {
  const colors = useTheme();
  return (
    <TextInput
      placeholderTextColor={colors.inkFaint}
      {...props}
      style={[
        {
          backgroundColor: colors.paperRaised,
          borderRadius: radii.radius,
          borderWidth: 1,
          borderColor: colors.divider,
          paddingHorizontal: space.md,
          minHeight: fieldHeight,
          paddingVertical: space.sm,
          color: colors.ink,
          ...typography.body,
        },
        props.style,
      ]}
    />
  );
}

/** A whole number typed as text: what is typed is kept as it is, and the form is told the number (or null when empty). */
export function NumberInput({
  value,
  onChange,
  testID,
  width = 72,
}: {
  value: number | null;
  onChange: (n: number | null, text: string) => void;
  testID: string;
  width?: number;
}): React.ReactElement {
  const [text, setText] = React.useState(value === null ? '' : String(value));
  React.useEffect(() => {
    // Something other than typing changed it (a different job opened): follow it.
    setText((t) => (t.trim() === '' ? (value === null ? '' : String(value)) : t));
  }, [value]);
  return (
    <Input
      value={text}
      keyboardType="number-pad"
      testID={testID}
      style={{ width }}
      onChangeText={(v) => {
        setText(v);
        const t = v.trim();
        onChange(t === '' ? null : Number(t), t);
      }}
    />
  );
}

export function SwitchRow({
  label,
  value,
  onChange,
  testID,
  disabled = false,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
  testID: string;
  disabled?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ marginBottom: space.lg }}>
      <Text style={{ ...typography.meta, color: colors.ink3, marginBottom: space.xs }}>
        {label}
      </Text>
      <View style={{ flexDirection: 'row' }}>
        <ToggleSwitch
          label={label}
          value={value}
          onChange={onChange}
          testID={testID}
          disabled={disabled}
        />
      </View>
    </View>
  );
}

/** A small outlined button: Test check, Insert value. */
export function SmallButton({
  label,
  onPress,
  testID,
  busy = false,
  icon,
}: {
  label: string;
  onPress: () => void;
  testID: string;
  busy?: boolean;
  icon?: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.xs,
        paddingHorizontal: space.md,
        paddingVertical: space.sm,
        borderRadius: radii.radius,
        borderWidth: 1,
        borderColor: colors.divider,
        backgroundColor: colors.paperRaised,
        opacity: busy ? 0.6 : 1,
      }}
    >
      {icon}
      <Text style={{ color: colors.ink, fontFamily: fonts.body, fontSize: textMin }}>{label}</Text>
    </Pressable>
  );
}
