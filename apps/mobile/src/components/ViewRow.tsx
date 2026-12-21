// The Chats tab's view row (spec/15 § View row): status chips for what the list
// shows, scrolling sideways under a fade at the right edge, and a layers icon
// pinned at the row's right end that opens a small menu for how the list is
// grouped (Project · Status · Tasks). Replaces the two boxed dropdowns, which
// were too big for the row and cut their own labels off.

import { useExperimental, useBatchStore, useBatchView } from '@patch/client';
import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import type { ViewInstance } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { Layers } from 'lucide-react-native';
import { useUiStore } from '../stores/uiStore';
import {
  applySidebarView,
  sidebarViewFrom,
  SIDEBAR_GROUPINGS,
  SIDEBAR_VIEW_OPTIONS,
  type SidebarGrouping,
  type SidebarView,
} from '@patch/client';
import { fonts, radii, space, useTheme } from '../lib/theme';
import { type Anchor, usePopoverPlace } from '../lib/popoverPlace';
import { Popover } from './ui/Popover';
import { PressableRow } from './ui/PressableRow';

const FADE_WIDTH = 32;
const ICON_WIDTH = 40;
const ICON_HEIGHT = 36;

/** The grouping the list is actually drawn with: Tasks falls back to Project while its switch is off. */
export function useEffectiveGrouping(): SidebarGrouping {
  const grouping = useUiStore((s) => s.grouping);
  const tasksOn = useExperimental('experimentalTasks');
  return grouping === 'tasks' && !tasksOn ? 'project' : grouping;
}

export function SidebarViewRow(): React.ReactElement {
  const colors = useTheme();
  const { beside } = usePopoverPlace();
  const batchOn = useExperimental('experimentalBatch');
  const tasksOn = useExperimental('experimentalTasks');
  const { shown: batchShown } = useBatchView();
  const setMode = useBatchStore((s) => s.setMode);
  const attentionOnly = useUiStore((s) => s.attentionOnly);
  const setAttentionOnly = useUiStore((s) => s.setAttentionOnly);
  const stateFilter = useUiStore((s) => s.stateFilter);
  const setStateFilter = useUiStore((s) => s.setStateFilter);
  const setGrouping = useUiStore((s) => s.setGrouping);
  const grouping = useEffectiveGrouping();
  const view = sidebarViewFrom(batchShown, attentionOnly, stateFilter);

  const iconRef = React.useRef<ViewInstance>(null);
  const [anchor, setAnchor] = React.useState<Anchor | null>(null);
  const close = (): void => setAnchor(null);

  const chips = SIDEBAR_VIEW_OPTIONS.filter((o) => batchOn || o.value !== 'batch');
  const groupings = SIDEBAR_GROUPINGS.filter((o) => tasksOn || o.value !== 'tasks');

  return (
    <View
      testID="chats-view-row"
      style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.sm }}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            paddingLeft: space.lg,
            paddingRight: FADE_WIDTH,
            gap: space.sm,
            alignItems: 'center',
          }}
        >
          {chips.map((o) => {
            const chosen = o.value === view;
            return (
              <Pressable
                key={o.value}
                testID={`chats-view-chip-${o.value}`}
                accessibilityRole="button"
                accessibilityState={{ selected: chosen }}
                onPress={() =>
                  applySidebarView(o.value as SidebarView, {
                    setBatchMode: (on) => setMode(on ? 'batch' : 'regular'),
                    setAttentionOnly,
                    setStateFilter,
                  })
                }
                style={{
                  paddingVertical: 6,
                  paddingHorizontal: space.md,
                  borderRadius: radii.pill,
                  borderWidth: 1,
                  borderColor: chosen ? colors.accentSoft : colors.divider,
                  backgroundColor: chosen ? colors.accentTint : colors.paperRaised,
                }}
              >
                <Text
                  style={{
                    fontSize: 14,
                    fontFamily: chosen ? fonts.bodyBold : fonts.body,
                    color: chosen ? colors.leafSoft : colors.ink2,
                  }}
                >
                  {o.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <View
          pointerEvents="none"
          testID="chats-view-fade"
          style={{ position: 'absolute', top: 0, bottom: 0, right: 0, width: FADE_WIDTH }}
        >
          <Svg width="100%" height="100%" preserveAspectRatio="none">
            <Defs>
              <LinearGradient id="viewRowFade" x1="0" y1="0" x2="1" y2="0">
                <Stop offset="0" stopColor={colors.paper} stopOpacity="0" />
                <Stop offset="1" stopColor={colors.paper} stopOpacity="1" />
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width="100%" height="100%" fill="url(#viewRowFade)" />
          </Svg>
        </View>
      </View>
      <Pressable
        ref={iconRef}
        testID="chats-grouping-button"
        accessibilityRole="button"
        accessibilityLabel="Group by"
        onPress={() =>
          iconRef.current?.measureInWindow((x, y, width, height) =>
            setAnchor({ x, y, width, height }),
          )
        }
        style={{
          width: ICON_WIDTH,
          height: ICON_HEIGHT,
          alignItems: 'center',
          justifyContent: 'center',
          marginRight: space.sm,
        }}
      >
        <Layers size={24} color={colors.ink2} />
      </Pressable>
      {anchor === null ? null : (
        <Popover
          testID="chats-grouping-menu"
          name="ViewRow grouping"
          onClose={close}
          place={beside(anchor, 'right')}
          dismissLabel="Dismiss group menu"
        >
          {groupings.map((o) => (
            <PressableRow
              popover
              key={o.value}
              testID={`chats-grouping-${o.value}`}
              label={o.label}
              current={o.value === grouping}
              onPress={() => {
                close();
                setGrouping(o.value);
              }}
            />
          ))}
        </Popover>
      )}
    </View>
  );
}
