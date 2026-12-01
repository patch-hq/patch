import React from 'react';
import type { ChatRow } from '../../stores/types';
import { AnchoredMenu } from '../AnchoredMenu';
import { ChatActionsMenu } from '../ChatActionsMenu';
import {
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Phone,
  Search,
  Settings,
  Video,
} from 'lucide-react-native';
import { type Href, useRouter } from 'expo-router';
import { JobTickChip } from '../chatBars/JobTickBar';
import { Modal, Pressable, Text, View } from 'react-native';
import { ReachSwitch } from '../ReachSwitch';
import {
  SPECIAL_THREAD_IDS,
  compactModelLabel,
  folderName,
  isReservedSpecialThread,
} from '@patch/wire';
import { fixed, fonts, radii, space, typography, useTheme } from '../../lib/theme';
import { goHome } from '../../lib/goBack';
import { isLiveDelegate } from '../../lib/delegateStatus';
import { startCall, startVoiceCall } from '../../lib/voiceCall';
import { startVideoCall } from '../../lib/callVideo';
import { swipeNeighbours } from '../../lib/chatSwipeOrder';
import { useChatStore } from '../../stores/chatStore';
import { useExperimentalFeatures } from '../../stores/settingsStore';
import { usePresenceStore } from '../../stores/presenceStore';
import { useShallow } from 'zustand/react/shallow';

/** The chat screen's top bar: back, crumb and status chips, title, prev/next, call, find and the actions menu; plus the full-title modal. */
export function ChatHeader({
  chatId,
  row,
  title,
  readOnlyMirror,
  onToggleFind,
}: {
  chatId: string;
  row: ChatRow | undefined;
  title: string;
  readOnlyMirror: boolean;
  onToggleFind: () => void;
}): React.ReactElement {
  const experimental = useExperimentalFeatures();
  const colors = useTheme();
  const router = useRouter();
  const [callMenuOpen, setCallMenuOpen] = React.useState(false);
  const [titleModalOpen, setTitleModalOpen] = React.useState(false);
  const hostLabel = usePresenceStore((s) =>
    row?.hostId ? (s.hosts[row.hostId]?.host?.hostName ?? row.hostId).trim() : '',
  );
  const runningWorkers = useChatStore(
    (s) =>
      Object.values(s.delegateUpdates[chatId] ?? {}).filter((d) => isLiveDelegate(d, Date.now()))
        .length,
  );
  // The chats either side of this one in the Chats tab's order. Selected as the two ids, not the whole map,
  // so a streamed event that only moves a preview does not re-render the screen. Null at an end, or when
  // this chat is outside the live list.
  const neighbours = useChatStore(useShallow((s) => swipeNeighbours(s.chats, chatId)));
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
              title to a letter. Status chips ride this line, not the title row, for the same reason. A tap opens
              the full text in a modal. A special thread has no crumb: its fixed label IS the title. */}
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
            {row?.model ? (
              <Text
                testID="chat-model"
                style={{
                  ...typography.meta,
                  color: colors.ink3,
                  marginLeft: space.sm,
                  flexShrink: 0,
                }}
                numberOfLines={1}
              >
                {compactModelLabel(row.model)}
              </Text>
            ) : null}
            {runningWorkers > 0 ? (
              <View
                testID="header-workers"
                style={{
                  backgroundColor: colors.lineSoft,
                  paddingHorizontal: space.sm,
                  paddingVertical: 2,
                  borderRadius: radii.pill,
                  marginLeft: space.sm,
                  flexShrink: 0,
                }}
              >
                <Text
                  style={{ ...typography.meta, fontFamily: fonts.bodyMedium, color: colors.ink2 }}
                >
                  {runningWorkers} {runningWorkers === 1 ? 'worker' : 'workers'}
                </Text>
              </View>
            ) : null}
            <JobTickChip chatId={chatId} />
            {row?.awaitingPermission ? (
              <View
                style={{
                  backgroundColor: colors.waitingTint,
                  paddingHorizontal: space.sm,
                  paddingVertical: 2,
                  borderRadius: radii.pill,
                  marginLeft: space.sm,
                  flexShrink: 0,
                }}
              >
                <Text
                  style={{ ...typography.meta, fontFamily: fonts.bodyMedium, color: colors.ink }}
                >
                  waiting on you
                </Text>
              </View>
            ) : null}
          </View>
          <Text style={{ ...typography.title, color: colors.ink }} numberOfLines={1}>
            {title}
          </Text>
        </Pressable>
        {/* Previous / next chat in the Chats tab's order (spec/15 § Chat detail). */}
        <Pressable
          testID="chat-prev"
          onPress={() => neighbours.prev && router.replace(`/chats/${neighbours.prev}` as Href)}
          disabled={neighbours.prev === null}
          style={{ padding: space.xs, opacity: neighbours.prev === null ? 0.3 : 1 }}
          accessibilityRole="button"
          accessibilityLabel="Previous chat"
          accessibilityState={{ disabled: neighbours.prev === null }}
        >
          <ChevronUp size={20} color={colors.ink} />
        </Pressable>
        <Pressable
          testID="chat-next"
          onPress={() => neighbours.next && router.replace(`/chats/${neighbours.next}` as Href)}
          disabled={neighbours.next === null}
          style={{ padding: space.xs, opacity: neighbours.next === null ? 0.3 : 1 }}
          accessibilityRole="button"
          accessibilityLabel="Next chat"
          accessibilityState={{ disabled: neighbours.next === null }}
        >
          <ChevronDown size={20} color={colors.ink} />
        </Pressable>
        {/* The only place a sustained voice CALL starts on mobile (spec/15 § Chat detail); hidden on a read-only
            mirror. A long press starts hands-free, the same session with the line left open (spec/07 § Session modes). */}
        {experimental && !readOnlyMirror ? (
          <Pressable
            onPress={() => void startCall(chatId)}
            onLongPress={() => setCallMenuOpen(true)}
            style={{ padding: space.sm }}
            accessibilityRole="button"
            accessibilityLabel="Start voice call"
            accessibilityHint="Long press for call options"
          >
            <Phone size={20} color={colors.ink} />
          </Pressable>
        ) : null}
        {experimental && !readOnlyMirror ? (
          <Pressable
            testID="chat-video-call"
            onPress={() => void startVideoCall(chatId)}
            style={{ padding: space.sm }}
            accessibilityRole="button"
            accessibilityLabel="Start video call"
          >
            <Video size={20} color={colors.ink} />
          </Pressable>
        ) : null}
        {/* Long-press the call button: Call, Hands-free, Voice settings. */}
        <AnchoredMenu
          visible={callMenuOpen}
          onDismiss={() => setCallMenuOpen(false)}
          items={[
            { id: 'call', label: 'Call', testID: 'call-menu-call' },
            { id: 'video', label: 'Video call', testID: 'call-menu-video' },
            { id: 'hands-free', label: 'Hands-free', testID: 'call-menu-hands-free' },
            { id: 'voice-settings', label: 'Voice settings', testID: 'call-menu-settings' },
          ]}
          onSelect={(id) => {
            setCallMenuOpen(false);
            if (id === 'call') void startCall(chatId);
            else if (id === 'video') void startVideoCall(chatId);
            else if (id === 'hands-free') startVoiceCall(chatId, 'hands-free');
            else router.push('/settings/voice' as Href);
          }}
        />
        {/* The reach switch and the Manager's own settings (spec/15 § Voice tab (Manager)). */}
        {chatId === SPECIAL_THREAD_IDS.manager ? <ReachSwitch /> : null}
        {chatId === SPECIAL_THREAD_IDS.manager ? (
          <Pressable
            testID="chat-manager-settings"
            onPress={() => router.push('/settings/manager' as Href)}
            style={{ padding: space.sm }}
            accessibilityRole="button"
            accessibilityLabel="Manager settings"
          >
            <Settings size={20} color={colors.ink} />
          </Pressable>
        ) : null}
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
        {/* ⋯ — New chat, Call, Tools, Pin, Snooze, Archive, Disable, Delete:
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
