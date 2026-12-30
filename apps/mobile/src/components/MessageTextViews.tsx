// The full-screen views a message's text opens in: an editor and a selectable copy.
import React from 'react';
import { Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Copy, X } from 'lucide-react-native';
import { fonts, radii, space, typography, useTheme } from '../lib/theme';
import { Viewer } from './ui/Viewer';

export function MessageEditView({
  visible,
  draft,
  onDraft,
  onSave,
  onCancel,
}: {
  visible: boolean;
  draft: string;
  onDraft: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <View
        testID="message-edit-view"
        style={{
          flex: 1,
          backgroundColor: colors.paper,
          paddingTop: insets.top + space.sm,
          paddingBottom: insets.bottom + space.sm,
          paddingHorizontal: space.md,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
          <Pressable
            testID="message-edit-cancel"
            onPress={onCancel}
            accessibilityRole="button"
            style={{ padding: space.sm }}
          >
            <Text style={{ fontSize: 15, fontFamily: fonts.body, color: colors.ink2 }}>Cancel</Text>
          </Pressable>
          <View style={{ flex: 1 }} />
          <Pressable
            testID="message-edit-save"
            onPress={onSave}
            accessibilityRole="button"
            style={{ padding: space.sm }}
          >
            <Text style={{ fontSize: 15, fontFamily: fonts.body, color: colors.ink }}>Save</Text>
          </Pressable>
        </View>
        <TextInput
          testID="message-edit-input"
          value={draft}
          onChangeText={onDraft}
          multiline
          autoFocus
          style={{
            flex: 1,
            textAlignVertical: 'top',
            fontSize: 16,
            fontFamily: fonts.body,
            color: colors.ink,
            paddingTop: space.md,
          }}
        />
      </View>
    </Modal>
  );
}

export function MessageSelectView({
  visible,
  text,
  toast,
  onClose,
  onCopyAll,
}: {
  visible: boolean;
  text: string | null;
  toast: string | null;
  onClose: () => void;
  onCopyAll: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Viewer visible={visible} animationType="none" onClose={onClose}>
      <View
        testID="message-select-view"
        style={{
          flex: 1,
          backgroundColor: colors.paper,
          paddingTop: insets.top + space.sm,
          paddingBottom: insets.bottom,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.md }}>
          <Pressable
            onPress={onClose}
            style={{ padding: space.sm }}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <X size={22} color={colors.ink} />
          </Pressable>
          <Text style={{ ...typography.title, flex: 1, color: colors.ink }}>Select text</Text>
          <Pressable
            testID="message-select-copy-all"
            onPress={onCopyAll}
            style={{ padding: space.sm }}
            accessibilityRole="button"
            accessibilityLabel="Copy all"
          >
            <Copy size={20} color={colors.ink2} />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ padding: space.lg }}>
          <Text
            testID="message-select-text"
            selectable
            style={{ color: colors.ink, fontSize: 16, lineHeight: 24, fontFamily: fonts.body }}
          >
            {text}
          </Text>
        </ScrollView>
        {toast !== null ? <Toast message={toast} /> : null}
      </View>
    </Viewer>
  );
}

export function Toast({
  message,
  anchor = 'bottom',
}: {
  message: string;
  /** 'top': the sheet is open underneath and would otherwise sit behind it. */
  anchor?: 'top' | 'bottom';
}): React.ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        ...(anchor === 'top' ? { top: insets.top + space.lg } : { bottom: space.xxxl * 2 }),
        alignItems: 'center',
      }}
    >
      <Text
        testID="message-copied-toast"
        accessibilityLiveRegion="polite"
        style={{
          color: colors.paper,
          backgroundColor: colors.ink,
          paddingHorizontal: space.lg,
          paddingVertical: space.sm,
          borderRadius: radii.lg,
          overflow: 'hidden',
          fontFamily: fonts.bodyBold,
          fontSize: 14,
        }}
      >
        {message}
      </Text>
    </View>
  );
}
