import { useRaisedStatusBar } from '../../lib/statusBarTone';
import React from 'react';
import type { ChatRow } from '../../stores/types';
import { ChatActionsMenu } from '../ChatActionsMenu';
import { ChevronLeft, Search } from 'lucide-react-native';
import { useRouter } from 'expo-router';
import { Modal, Pressable, Text, View } from 'react-native';
import { folderName, isReservedSpecialThread } from '@patch/wire';
import { fixed, radii, space, typography, useTheme } from '../../lib/theme';
import { goHome } from '../../lib/goBack';
import { usePresenceStore, hostNameOf } from '../../stores/presenceStore';

/** The chat screen's top bar: back, folder · host crumb over the title, find and the actions menu; plus the full-title modal. */
export function ChatHeader({
  chatId,
  row,
  title,
  onToggleFind,
}: {
  chatId: string;
  row: ChatRow | undefined;
  title: string;
  onToggleFind: () => void;
}): React.ReactElement {
  const colors = useTheme();
  // The status-bar strip matches this screen's white top bar (spec/15 § Safe area).
  useRaisedStatusBar();
  const router = useRouter();
  const [titleModalOpen, setTitleModalOpen] = React.useState(false);
  const hostLabel = usePresenceStore((s) =>
    row?.hostId ? hostNameOf(s.hosts[row.hostId], row.hostId).trim() : '',
  );
  return (
    <>
      <View
        testID="chat-header"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          // The root SafeAreaView already clears the status bar (spec/15 § Safe area); more padding counts the inset twice.
          paddingTop: space.sm,
          paddingHorizontal: space.md,
          paddingBottom: space.sm,
          backgroundColor: colors.paperRaised,
          borderBottomWidth: 1,
          borderColor: colors.lineSoft,
        }}
      >
        <Pressable
          onPress={() => goHome(router)}
          style={{ padding: space.sm }}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <ChevronLeft size={22} color={colors.ink} />
        </Pressable>
        <Pressable
          onPress={() => setTitleModalOpen(true)}
          style={{ flex: 1, paddingHorizontal: space.sm }}
          accessibilityRole="button"
          accessibilityLabel="Chat name — tap to view in full"
        >
          {/* The folder NAME on ONE line (spec/15 § Chat detail): a long path wrapped in this flex box crushes the
              title to a letter. A tap opens the full text in a modal. A special thread has no crumb: its fixed label IS the title. */}
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            {isReservedSpecialThread(chatId) ? null : (
              <Text
                testID="chat-folder"
                style={{ ...typography.meta, color: colors.ink3, flexShrink: 1 }}
                numberOfLines={1}
              >
                {[row?.folder ? folderName(row.folder) : null, hostLabel !== '' ? hostLabel : null]
                  .filter((p): p is string => p !== null)
                  .join(' · ') || '—'}
              </Text>
            )}
          </View>
          <Text style={{ ...typography.title, color: colors.ink }} numberOfLines={1}>
            {title}
          </Text>
        </Pressable>
        {/* Find in this chat (spec/15 § Find in chat). */}
        <Pressable
          testID="chat-find-toggle"
          onPress={onToggleFind}
          style={{ padding: space.sm }}
          accessibilityRole="button"
          accessibilityLabel="Find in chat"
        >
          <Search size={20} color={colors.ink} />
        </Pressable>
        {/* ⋯ — Previous / Next, Call, New chat, Tools, Pin, Snooze, Archive, Disable, Delete:
            whichever apply to this chat (spec/15 § Chat detail). */}
        <ChatActionsMenu chatId={chatId} row={row} />
      </View>
      <Modal
        testID="chat-title-modal"
        visible={titleModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setTitleModalOpen(false)}
      >
        <Pressable
          testID="chat-title-modal-backdrop"
          onPress={() => setTitleModalOpen(false)}
          style={{
            flex: 1,
            backgroundColor: fixed.backdrop,
            alignItems: 'center',
            justifyContent: 'center',
            padding: space.xl,
          }}
        >
          {/* Stop the tap from bubbling to the backdrop — the card itself
              should not dismiss the modal. */}
          <Pressable
            onPress={(e) => e.stopPropagation()}
            style={{
              backgroundColor: colors.paperRaised,
              borderRadius: radii.lg,
              padding: space.lg,
              width: '100%',
            }}
          >
            <Text
              testID="chat-title-modal-folder"
              style={{ ...typography.meta, color: colors.ink3 }}
            >
              {row?.folder ?? '—'}
            </Text>
            <Text style={{ ...typography.title, color: colors.ink, marginTop: space.sm }}>
              {title}
            </Text>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}
