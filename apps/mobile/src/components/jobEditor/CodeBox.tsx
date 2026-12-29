// A boxed, monospace editor with a heading row: the check, and a script's command. The heading row
// carries the buttons beside it and the control that takes the text up to the whole screen.

import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { Maximize2 } from 'lucide-react-native';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { ExpandedEditor } from './ExpandedEditor';

export function CodeBox({
  label,
  value,
  onChange,
  testID,
  buttons,
  expandedButtons,
  above,
  below,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  testID: string;
  /** Beside the expand control in the heading row. */
  buttons?: React.ReactNode;
  /** The same, in the expanded editor's header. */
  expandedButtons?: React.ReactNode;
  /** Between the heading row and the text. */
  above?: React.ReactNode;
  /** Under the text, inside the box. */
  below?: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  const [expanded, setExpanded] = React.useState(false);
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: colors.divider,
        borderRadius: radii.radius,
        backgroundColor: colors.paperRaised,
        overflow: 'hidden',
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          paddingHorizontal: space.md,
          paddingVertical: space.sm,
          borderBottomWidth: 1,
          borderColor: colors.lineSoft,
        }}
      >
        <Text style={{ ...typography.meta, color: colors.ink3, flex: 1 }}>{label}</Text>
        {buttons}
        <Pressable
          onPress={() => setExpanded(true)}
          testID={`${testID}-expand`}
          accessibilityLabel={`Expand ${label.toLowerCase()}`}
          style={{ padding: space.xs }}
        >
          <Maximize2 size={18} color={colors.ink2} />
        </Pressable>
      </View>
      {above}
      <TextInput
        value={value}
        onChangeText={onChange}
        multiline
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        testID={testID}
        placeholder="#!/usr/bin/env bash"
        placeholderTextColor={colors.inkFaint}
        style={{
          ...typography.code,
          color: colors.ink,
          minHeight: 140,
          padding: space.md,
          textAlignVertical: 'top',
        }}
      />
      {below}
      <ExpandedEditor
        visible={expanded}
        title={label}
        value={value}
        onChange={onChange}
        onClose={() => setExpanded(false)}
        mono
        actions={expandedButtons}
        footer={below}
        testID={`${testID}-expanded`}
      />
    </View>
  );
}
