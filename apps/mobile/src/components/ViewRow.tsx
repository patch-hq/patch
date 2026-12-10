// The Chats tab's view row (spec/15 § View row): status chips for what the list
// shows, scrolling sideways under a fade at the right edge, and a layers icon
// pinned at the row's right end that opens a small menu for how the list is
// grouped (Project · Status · Tasks). Replaces the two boxed dropdowns, which
// were too big for the row and cut their own labels off.

import React from 'react';
import { Modal, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import type { ViewInstance } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { Check, Layers } from 'lucide-react-native';
import { useExperimental } from '../stores/settingsStore';
import { useBatchStore, useBatchView } from '../stores/batchStore';
import { useUiStore } from '../stores/uiStore';
import {
  applySidebarView,
  sidebarViewFrom,
  SIDEBAR_VIEW_OPTIONS,
  type SidebarView,
} from '../lib/sidebarView';
import { SIDEBAR_GROUPINGS } from '../lib/statusGroups';
import type { SidebarGrouping } from '../lib/statusGroups';
import { fixed, fonts, radii, space, useTheme } from '../lib/theme';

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
  const { height: windowHeight } = useWindowDimensions();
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
  const [anchor, setAnchor] = React.useState<{ y: number; h: number } | null>(null);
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
        onPress={() => iconRef.current?.measureInWindow((_x, y, _w, h) => setAnchor({ y, h }))}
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
      <Modal visible={anchor !== null} transparent animationType="fade" onRequestClose={close}>
        <Pressable style={{ flex: 1 }} onPress={close} accessibilityLabel="Dismiss group menu">
          {anchor === null ? null : (
            <View
              testID="chats-grouping-menu"
              style={{
                position: 'absolute',
                top: Math.min(anchor.y + anchor.h, windowHeight - 200),
                right: space.sm + space.xs,
                minWidth: 200,
                backgroundColor: colors.bgElevated,
                borderRadius: radii.md,
                borderWidth: 1,
                borderColor: colors.lineSoft,
                paddingVertical: space.xs,
                elevation: 8,
                shadowColor: fixed.shadow,
                shadowOpacity: 0.18,
                shadowRadius: 12,
                shadowOffset: { width: 0, height: 4 },
              }}
            >
              {groupings.map((o) => (
                <Pressable
                  key={o.value}
                  testID={`chats-grouping-${o.value}`}
                  accessibilityRole="menuitem"
                  accessibilityState={{ selected: o.value === grouping }}
                  onPress={() => {
                    close();
                    setGrouping(o.value);
                  }}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingVertical: space.md,
                    paddingHorizontal: space.lg,
                    backgroundColor: pressed ? colors.accentTint : 'transparent',
                  })}
                >
                  <Text
                    style={{
                      fontSize: 15,
                      fontFamily: o.value === grouping ? fonts.bodyBold : fonts.body,
                      color: colors.ink,
                    }}
                  >
                    {o.label}
                  </Text>
                  {o.value === grouping ? <Check size={18} color={colors.leaf} /> : null}
                </Pressable>
              ))}
            </View>
          )}
        </Pressable>
      </Modal>
    </View>
  );
}
