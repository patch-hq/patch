import React from 'react';
import { Pressable, Switch, Text, TextInput, View } from 'react-native';
import type { JobDraft } from '@patch/client';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';

export type Update = (change: (d: JobDraft) => JobDraft) => void;

export interface SectionProps {
  draft: JobDraft;
  update: Update;
}

export function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ marginBottom: space.md }}>
      <Text style={{ ...typography.meta, color: colors.ink3, marginBottom: space.xs }}>
        {label}
      </Text>
      {children}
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
          paddingVertical: space.sm,
          color: colors.ink,
          fontFamily: fonts.body,
        },
        props.style,
      ]}
    />
  );
}

/** The mono, tall box a whole script goes in. */
export function ScriptInput(props: React.ComponentProps<typeof TextInput>): React.ReactElement {
  return (
    <Input
      autoCapitalize="none"
      autoCorrect={false}
      multiline
      placeholder="#!/usr/bin/env bash"
      {...props}
      style={{ ...typography.code, minHeight: 200, textAlignVertical: 'top' }}
    />
  );
}

/** A millisecond timeout typed as text; anything but a whole number is left for the schema to refuse. */
export function TimeoutInput({
  value,
  onChange,
  testID,
}: {
  value: number | undefined;
  onChange: (ms: number | undefined) => void;
  testID: string;
}): React.ReactElement {
  const [text, setText] = React.useState(value === undefined ? '' : String(value));
  return (
    <Input
      value={text}
      onChangeText={(v) => {
        setText(v);
        onChange(v.trim() === '' ? undefined : Number(v.trim()));
      }}
      keyboardType="number-pad"
      placeholder="60000"
      testID={testID}
    />
  );
}

export function Hint({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: object;
}): React.ReactElement {
  const colors = useTheme();
  return <Text style={{ color: colors.ink3, fontSize: textMin, ...style }}>{children}</Text>;
}

export function SectionTitle({
  children,
  spaced = false,
}: {
  children: React.ReactNode;
  spaced?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Text
      style={{
        color: colors.ink,
        fontFamily: fonts.bodyBold,
        marginBottom: space.sm,
        ...(spaced ? { marginTop: space.md } : {}),
      }}
    >
      {children}
    </Text>
  );
}

export function SwitchRow({
  label,
  value,
  onChange,
  testID,
  gap = space.sm,
  bold = false,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
  testID: string;
  gap?: number;
  bold?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: gap,
      }}
    >
      <Text style={{ color: colors.ink2, fontFamily: bold ? fonts.bodyBold : fonts.body }}>
        {label}
      </Text>
      <Switch value={value} onValueChange={onChange} testID={testID} />
    </View>
  );
}

export function Chip({
  active,
  onPress,
  testID,
  children,
  style,
}: {
  active: boolean;
  onPress: () => void;
  testID?: string;
  children: React.ReactNode;
  style?: object;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      style={{
        paddingHorizontal: space.md,
        paddingVertical: space.sm,
        borderRadius: radii.radius,
        borderWidth: 1,
        borderColor: active ? colors.leaf : colors.divider,
        backgroundColor: active ? colors.accentTint : colors.paperRaised,
        ...style,
      }}
    >
      {children}
    </Pressable>
  );
}

export function Pills<T extends string>({
  options,
  value,
  onChange,
  testID,
  multi,
}: {
  options: Array<{ value: T; label: string }>;
  value: T;
  /** Multi-select: every value in this list reads as active (overrides `value`). */
  multi?: readonly string[];
  onChange: (v: T) => void;
  testID?: string;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }} testID={testID}>
      {options.map((o) => {
        const active = multi ? multi.includes(o.value) : o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => onChange(o.value)}
            style={{
              paddingHorizontal: space.md,
              paddingVertical: space.sm,
              borderRadius: radii.pill,
              borderWidth: 1,
              borderColor: active ? colors.leaf : colors.divider,
              backgroundColor: active ? colors.accentTint : colors.paperRaised,
            }}
          >
            <Text
              style={{
                ...typography.meta,
                color: active ? colors.leafSoft : colors.ink2,
                fontFamily: active ? fonts.bodyMedium : fonts.body,
              }}
            >
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
