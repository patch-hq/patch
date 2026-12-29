// A text box taken up to the whole screen, for the check, a script and the prompt. It is a window of
// its own, so it pads past the navigation bar and the keyboard itself.

import React from 'react';
import { Modal, Pressable, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Minimize2 } from 'lucide-react-native';
import { useCoveredBottom } from '../../lib/keyboardInset';
import { radii, space, typography, useTheme } from '../../lib/theme';

function Body({
  title,
  value,
  onChange,
  onClose,
  mono,
  actions,
  footer,
  selection,
  onSelection,
  testID,
}: {
  title: string;
  value: string;
  onChange: (v: string) => void;
  onClose: () => void;
  mono: boolean;
  actions?: React.ReactNode;
  footer?: React.ReactNode;
  selection?: { start: number; end: number } | null;
  onSelection?: (s: { start: number; end: number }) => void;
  testID: string;
}): React.ReactElement {
  const colors = useTheme();
  const top = useSafeAreaInsets().top;
  const covered = useCoveredBottom();
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.paper,
        paddingTop: top,
        paddingBottom: covered,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          padding: space.md,
          borderBottomWidth: 1,
          borderColor: colors.lineSoft,
        }}
      >
        <Text style={{ ...typography.title, color: colors.ink, flex: 1 }}>{title}</Text>
        {actions}
        <Pressable
          onPress={onClose}
          testID={`${testID}-close`}
          accessibilityLabel="Close"
          style={{ padding: space.sm }}
        >
          <Minimize2 size={20} color={colors.ink} />
        </Pressable>
      </View>
      <TextInput
        value={value}
        onChangeText={onChange}
        multiline
        autoFocus
        selection={selection ?? undefined}
        onSelectionChange={(e) => onSelection?.(e.nativeEvent.selection)}
        autoCapitalize={mono ? 'none' : 'sentences'}
        autoCorrect={!mono}
        testID={`${testID}-input`}
        placeholderTextColor={colors.inkFaint}
        style={{
          flex: 1,
          padding: space.lg,
          textAlignVertical: 'top',
          color: colors.ink,
          borderRadius: radii.radius,
          ...(mono ? typography.code : typography.body),
        }}
      />
      {footer}
    </View>
  );
}

export function ExpandedEditor(props: {
  visible: boolean;
  title: string;
  value: string;
  onChange: (v: string) => void;
  onClose: () => void;
  mono?: boolean;
  /** Buttons beside the close control: Test check, Insert value. */
  actions?: React.ReactNode;
  /** Under the text: what Test check answered. */
  footer?: React.ReactNode;
  selection?: { start: number; end: number } | null;
  onSelection?: (s: { start: number; end: number }) => void;
  testID: string;
}): React.ReactElement {
  const { visible, mono = false, ...rest } = props;
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={props.onClose}>
      <SafeAreaProvider>
        <Body {...rest} mono={mono} />
      </SafeAreaProvider>
    </Modal>
  );
}
