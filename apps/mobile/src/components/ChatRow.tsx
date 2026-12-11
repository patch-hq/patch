// Single chat row in the Chats tab: one row of a card (spec/15 § Row tools).
//   - Tap        → open chat detail.
//   - Long-press → row actions sheet (Pin / Snooze / Archive / Send voice
//                  note / Delete).
//   - Swipe      → reveals the same Pin / Snooze / Archive actions as a
//                  three-button tray, either edge (Show in Pin's place on a
//                  hidden chat, spec/04 § Hidden), via `toggleArchive`/
//                  `togglePin`/`unsnoozeChat`, the exact functions the sheet's
//                  own Items call, so a swipe and a sheet tap do the same
//                  thing rather than being two competing implementations.
//
// No react-native-gesture-handler dependency: this codebase already solves
// its one other real gesture (ZoomableImageViewer's pinch/pan) with plain
// PanResponder + Animated, so the swipe tray follows the same convention
// rather than introducing a new native module.

import React from 'react';
import { Animated, PanResponder, Pressable, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import {
  AlarmClock,
  AlarmClockOff,
  Archive,
  Check,
  Eye,
  PackageOpen,
  Pin,
} from 'lucide-react-native';
import type { ChatRow as ChatRowT } from '../stores/types';
import { useChatBadge } from '../lib/chatBadge';
import { isHidden, isSnoozed } from '../stores/types';
import { StatusBadge } from './StatusBadge';
import { previewLine } from '../lib/badge';
import { deriveChatTitle } from '../lib/labels';
import { useAmbiguousHostLabel } from '../lib/hostLabel';
import { compactTime } from '../lib/compactTime';
import type { CardPos } from '../lib/chatList';
import { CardRule, cardGap, cardSlice } from './chats/Card';
import { chatStatusLabel, rowBack, snoozeStateLine } from '@patch/wire';
import { fonts, radii, space, typography, useTheme } from '../lib/theme';
import { useChatRow, useChatStore } from '../stores/chatStore';
import { confirmArchive } from '../lib/confirmArchive';
import {
  unsnoozeChat,
  showChatLongPressSheet,
  showChatSnoozeSheet,
  showHiddenChat,
  toggleArchive,
  togglePin,
} from './ChatLongPressSheet';

interface Props {
  row: ChatRowT;
  /** Search results (spec/03 § Chat search): the route to open — at the matched message. */
  to?: Href;
  /** Search results: the matched snippet, drawn as a line under the title. */
  matchLine?: React.ReactElement | null;
  /** Where the row sits in its card; a row on its own by default. */
  position?: CardPos;
  /** The project, named on the second line ahead of the preview (rows drawn outside their project's card). */
  project?: string;
  /** The right-hand time: the user's last activity by default; '' draws none. */
  trailing?: string;
  /** Search results: called when the row opens its chat, to clear the search. */
  onOpened?: () => void;
  /** A lifecycle screen's selection: a tick replaces the badge, a tap toggles it and the swipe is off. */
  selection?: { checked: boolean; onToggle: () => void };
  /** What a long press does instead of opening the row's sheet. */
  onLongPress?: () => void;
}

// How long a row's preview must be QUIET before we show its new value.
const PREVIEW_SETTLE_MS = 250;

// Settle the row preview. On load / reconnect the server sends a burst of
// entries per chat (history, the account feed), and every chat.message rewrites the row
// preview — so a row would otherwise "flick" through every intermediate
// message as it catches up. We hold the displayed preview steady until updates
// for this row have been quiet for PREVIEW_SETTLE_MS, so the row lands on its
// SETTLED latest preview instead of animating through history. A single live
// message just costs one settle delay, which is imperceptible.
export function useSettledPreview(row: ChatRowT): string {
  const target = previewLine(row);
  const [shown, setShown] = React.useState(target);
  React.useEffect(() => {
    if (target === shown) return;
    const t = setTimeout(() => setShown(target), PREVIEW_SETTLE_MS);
    return () => clearTimeout(t);
  }, [target, shown]);
  return shown;
}

// Width of ONE tray button. Three buttons (Pin, Snooze, Archive) means a full
// reveal is 3 * TRAY_BUTTON_WIDTH either side.
const TRAY_BUTTON_WIDTH = 56;
const TRAY_WIDTH = TRAY_BUTTON_WIDTH * 3;
// Fraction of TRAY_WIDTH a release must have crossed to snap open rather than
// spring back closed.
const OPEN_THRESHOLD = TRAY_WIDTH * 0.4;

function TrayButton({
  icon,
  label,
  onPress,
}: {
  icon: React.ReactNode;
  label: string;
  onPress: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{
        width: TRAY_BUTTON_WIDTH,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: colors.paperRaised,
      }}
    >
      {icon}
    </Pressable>
  );
}

/** The swipe trays behind a row. They change only with the few facts they show, not with every preview the row gets. */
const RowTrays = React.memo(function RowTrays({
  getRow,
  hidden,
  pinned,
  snoozed,
  archived,
  translateX,
  closeTray,
}: {
  getRow: () => ChatRowT;
  hidden: boolean;
  pinned: boolean;
  snoozed: boolean;
  archived: boolean;
  translateX: Animated.Value;
  closeTray: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const buttons = (
    <>
      {/* A hidden row's first slot is Show: it is what the Hidden screen is
          for, and pinning a chat that stays hidden changes nothing visible. */}
      {hidden ? (
        <TrayButton
          icon={<Eye size={20} color={colors.ink2} />}
          label="Show chat"
          onPress={() => {
            closeTray();
            showHiddenChat(getRow().chatId);
          }}
        />
      ) : (
        <TrayButton
          icon={<Pin size={20} color={colors.ink2} />}
          label={pinned ? 'Unpin chat' : 'Pin chat'}
          onPress={() => {
            closeTray();
            togglePin(getRow());
          }}
        />
      )}
      <TrayButton
        icon={
          snoozed ? (
            <AlarmClockOff size={20} color={colors.ink2} />
          ) : (
            <AlarmClock size={20} color={colors.ink2} />
          )
        }
        label={snoozed ? 'Unsnooze chat' : 'Snooze chat'}
        onPress={() => {
          closeTray();
          if (snoozed) unsnoozeChat(getRow().chatId);
          else showChatSnoozeSheet(getRow());
        }}
      />
      <TrayButton
        icon={
          archived ? (
            <PackageOpen size={20} color={colors.ink2} />
          ) : (
            <Archive size={20} color={colors.ink2} />
          )
        }
        label={archived ? 'Unarchive chat' : 'Archive chat'}
        onPress={() => {
          closeTray();
          confirmArchive(getRow(), () => toggleArchive(getRow()));
        }}
      />
    </>
  );
  const edge = {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: TRAY_WIDTH,
    flexDirection: 'row',
    borderRadius: radii.md,
    overflow: 'hidden',
  } as const;
  return (
    <>
      <Animated.View
        testID="swipe-tray-left"
        pointerEvents="box-none"
        style={{
          ...edge,
          // Invisible until the row slides, so it can never show through the card.
          opacity: translateX.interpolate({
            inputRange: [0, 8],
            outputRange: [0, 1],
            extrapolate: 'clamp',
          }),
          left: 0,
        }}
      >
        {buttons}
      </Animated.View>
      <Animated.View
        testID="swipe-tray-right"
        pointerEvents="box-none"
        style={{
          ...edge,
          opacity: translateX.interpolate({
            inputRange: [-8, 0],
            outputRange: [1, 0],
            extrapolate: 'clamp',
          }),
          right: 0,
        }}
      >
        {buttons}
      </Animated.View>
    </>
  );
});

/**
 * A chat's row in the Chats tab, reading its own row so only a change to this chat redraws it.
 * A chat the store does not hold (a lifecycle screen's) is drawn from `fallback`.
 */
export const ChatRowItem = React.memo(function ChatRowItem({
  chatId,
  fallback,
  ...rest
}: Omit<Props, 'row'> & { chatId: string; fallback?: ChatRowT }): React.ReactElement | null {
  const row = useChatRow(chatId) ?? fallback;
  return row === undefined ? null : <ChatRowView row={row} {...rest} />;
});

function ChatRowView({
  row,
  to,
  matchLine,
  position = 'only',
  project,
  trailing = compactTime(row.lastUserActivity),
  onOpened,
  selection,
  onLongPress,
}: Props): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const badge = useChatBadge(row);
  // Back from a snooze (spec/04 § Snooze → Back): only on a row that is drawn live,
  // never on the Snoozed or Archived screens.
  const back = isSnoozed(row) || row.status === 'archived' ? null : rowBack(row);
  // A snoozed chat that needs you is drawn live, with a quiet line saying it is snoozed.
  const stateLine = row.snoozeShown && isSnoozed(row) ? snoozeStateLine(row.snoozedUntil!) : null;

  const activeId = useChatStore((s) => s.activeChatId);
  const isActive = activeId === row.chatId;

  const preview = useSettledPreview(row);
  const hostLabel = useAmbiguousHostLabel(row);
  const detail = project === undefined ? preview : preview ? `${project} · ${preview}` : project;
  // The server's status in words (spec/05 § Chat status), shared with the web and the CLI.
  const statusLabel = chatStatusLabel(row.chatStatus);

  // Swipe-to-reveal (spec/15 § Row tools). `translateX` slides the row itself; the tray
  // behind it is always mounted at both edges but only reachable once the row
  // has slid clear, since the row sits on top and blocks touches at 0.
  const [translateX] = React.useState(() => new Animated.Value(0));
  // The trays are mounted when a touch lands on the row, not with every row of the list: a row nobody swipes never draws them.
  const [traysOn, setTraysOn] = React.useState(false);
  const dragStartX = React.useRef(0);
  const latest = React.useRef(row);
  latest.current = row;
  const getRow = React.useCallback(() => latest.current, []);
  const closeTray = React.useCallback((): void => {
    Animated.spring(translateX, { toValue: 0, useNativeDriver: true }).start();
  }, [translateX]);
  const [panResponder] = React.useState(() =>
    PanResponder.create({
      // A vertical drag must reach the FlatList untouched — only claim the
      // gesture once the motion is clearly more horizontal than vertical, and
      // only past a small deadzone so an ordinary tap never gets misread as a
      // swipe attempt.
      onMoveShouldSetPanResponder: (_e, g) =>
        Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
      onPanResponderGrant: () => {
        dragStartX.current = 0;
        translateX.stopAnimation((value) => {
          dragStartX.current = value;
        });
      },
      onPanResponderMove: (_e, g) => {
        const next = dragStartX.current + g.dx;
        translateX.setValue(Math.max(-TRAY_WIDTH, Math.min(TRAY_WIDTH, next)));
      },
      onPanResponderRelease: (_e, g) => {
        const next = dragStartX.current + g.dx;
        if (next <= -OPEN_THRESHOLD) {
          Animated.spring(translateX, { toValue: -TRAY_WIDTH, useNativeDriver: true }).start();
        } else if (next >= OPEN_THRESHOLD) {
          Animated.spring(translateX, { toValue: TRAY_WIDTH, useNativeDriver: true }).start();
        } else {
          closeTray();
        }
      },
    }),
  );

  return (
    <View
      style={{
        marginHorizontal: space.md,
        marginBottom: cardGap(position),
      }}
    >
      {/* Trays sit UNDER the row (rendered first) at both edges; the row on
          top only lets them show once it has slid clear. */}
      {traysOn && !selection ? (
        <RowTrays
          getRow={getRow}
          hidden={isHidden(row)}
          pinned={row.pinned}
          snoozed={isSnoozed(row)}
          archived={row.status === 'archived'}
          translateX={translateX}
          closeTray={closeTray}
        />
      ) : null}
      <Animated.View
        testID="chat-row-surface"
        onTouchStart={() => setTraysOn(true)}
        {...(selection ? {} : panResponder.panHandlers)}
        style={{
          transform: [{ translateX }],
          paddingHorizontal: space.md,
          paddingVertical: space.md,
          flexDirection: 'row',
          alignItems: 'center',
          // A soft card on the paper, the accent tint when active; rows of one card share it.
          ...cardSlice(position, isActive ? colors.accentTint : colors.paperRaised),
        }}
      >
        <CardRule pos={position} colors={colors} />
        <Pressable
          onPress={() => {
            if (selection) return selection.onToggle();
            onOpened?.();
            router.push(to ?? `/chats/${row.chatId}`);
          }}
          onLongPress={selection ? undefined : (onLongPress ?? (() => showChatLongPressSheet(row)))}
          delayLongPress={350}
          style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}
          accessibilityRole="button"
          accessibilityLabel={`Open chat ${deriveChatTitle(row)}`}
        >
          {selection ? (
            <View
              testID={`row-check-${row.chatId}`}
              accessibilityState={{ checked: selection.checked }}
              style={{
                width: 22,
                height: 22,
                borderRadius: radii.pill,
                borderWidth: 1.5,
                borderColor: selection.checked ? colors.leaf : colors.ink3,
                backgroundColor: selection.checked ? colors.leaf : 'transparent',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {selection.checked ? <Check size={14} color={colors.onAccent} /> : null}
            </View>
          ) : badge === 'signin' ? (
            // Waiting for sign-in carries its Sign in action on the row too
            // (spec/05 § Chat status): the badge goes to Settings, where the
            // sign-in is.
            <Pressable
              testID={`row-signin-${row.chatId}`}
              accessibilityRole="button"
              accessibilityLabel="Sign in"
              hitSlop={8}
              onPress={() => router.push('/(tabs)/settings')}
            >
              <StatusBadge badge={badge} />
            </Pressable>
          ) : (
            <StatusBadge badge={badge} statusKind={statusLabel?.kind ?? null} />
          )}
          <View style={{ flex: 1, marginLeft: space.md }}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              {row.pinned ? (
                <View style={{ marginRight: space.xs }}>
                  <Pin size={12} color={colors.ink3} />
                </View>
              ) : null}
              <Text
                numberOfLines={1}
                style={{
                  ...typography.rowTitle,
                  color: badge === 'read' ? colors.ink3 : colors.ink,
                  flexShrink: 1,
                }}
              >
                {deriveChatTitle(row)}
              </Text>
            </View>
            {back?.line ? (
              <Text
                testID={`snooze-back-line-${row.chatId}`}
                numberOfLines={1}
                style={{
                  ...typography.meta,
                  marginTop: 2,
                  color:
                    back.line.tone === 'ok'
                      ? colors.leafSoft
                      : back.line.tone === 'error'
                        ? colors.red
                        : back.line.tone === 'ask'
                          ? colors.ink
                          : colors.ink3,
                  fontFamily: back.line.tone === 'ask' ? fonts.bodyBold : fonts.body,
                }}
              >
                {back.line.text}
              </Text>
            ) : null}
            {stateLine ? (
              <View
                testID={`snooze-state-${row.chatId}`}
                style={{ flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: 2 }}
              >
                <AlarmClock size={12} color={colors.ink3} />
                <Text numberOfLines={1} style={{ ...typography.meta, color: colors.ink3 }}>
                  {stateLine}
                </Text>
              </View>
            ) : null}
            {statusLabel ? (
              <Text
                testID={`row-status-${row.chatId}`}
                numberOfLines={1}
                style={{
                  ...typography.meta,
                  marginTop: 2,
                  color:
                    statusLabel.kind === 'updating'
                      ? colors.waiting
                      : statusLabel.kind === 'failed' || statusLabel.kind === 'not_sent'
                        ? colors.red
                        : colors.ink3,
                }}
              >
                {statusLabel.text}
              </Text>
            ) : hostLabel || detail ? (
              <Text
                numberOfLines={1}
                style={{ ...typography.meta, color: colors.ink3, marginTop: 2 }}
              >
                {hostLabel ? (
                  <>
                    <Text testID={`row-host-${row.chatId}`}>{hostLabel}</Text>
                    {' · '}
                  </>
                ) : null}
                {detail}
              </Text>
            ) : null}
            {matchLine ?? null}
          </View>
        </Pressable>

        {trailing === '' ? null : (
          <Text
            testID={`row-time-${row.chatId}`}
            style={{
              ...typography.meta,
              alignSelf: 'flex-start',
              marginTop: 3,
              marginLeft: space.sm,
              color: colors.inkFaint,
            }}
          >
            {trailing}
          </Text>
        )}
      </Animated.View>
    </View>
  );
}
