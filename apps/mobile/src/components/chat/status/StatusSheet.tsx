import React, { useState, type ReactElement } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { ChevronDown, ChevronRight } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fonts, radii, space, textMin, useTheme } from '../../../lib/theme';
import { useNow } from '../../CallParts';
import { SheetProvider } from './sheetContext';
import type { StatusItem } from './types';

const SMALL = 13;

function Row({
  item,
  now,
  expanded,
  onToggle,
  onClose,
}: {
  item: StatusItem;
  now: number;
  expanded: boolean;
  onToggle: () => void;
  onClose: () => void;
}): ReactElement {
  const colors = useTheme();
  const Icon = item.icon;
  const hasDetail = item.detail !== undefined;
  const inline = hasDetail ? [] : (item.actions ?? []);
  const press = (): void => {
    if (item.onPress) {
      item.onPress();
      // A row that navigates leaves the sheet; one that expands in place (the browser) stays.
      if (!hasDetail) onClose();
    } else if (hasDetail) onToggle();
  };
  const interactive = item.onPress !== undefined || hasDetail;
  return (
    <View testID={item.testID ?? `status-row-${item.id}`}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44 }}>
        <Pressable
          testID={`${item.testID ?? item.id}-open`}
          accessibilityRole={interactive ? 'button' : 'text'}
          accessibilityLabel={item.summary}
          disabled={!interactive}
          onPress={press}
          style={{
            flex: 1,
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.sm,
            minHeight: 44,
          }}
        >
          {item.tier === 'running' && item.ended !== true ? (
            <ActivityIndicator
              size="small"
              color={colors.leaf}
              style={{ transform: [{ scale: 0.7 }], width: 18 }}
            />
          ) : (
            <Icon size={18} color={item.warn ? colors.amber : colors.ink3} />
          )}
          <View style={{ flex: 1 }}>
            <Text
              numberOfLines={1}
              style={{
                color: item.ended ? colors.ink3 : colors.ink,
                fontSize: textMin,
                textDecorationLine: item.ended ? 'line-through' : 'none',
                fontFamily: item.mono ? fonts.mono : fonts.body,
              }}
            >
              {item.summary}
            </Text>
            {item.kind !== undefined ? (
              <Text style={{ color: colors.ink3, fontSize: SMALL }}>
                {[item.kind, item.kindNote?.(now)].filter((x) => x).join(' · ')}
              </Text>
            ) : null}
          </View>
          {item.clock ? (
            <Text
              style={{ color: colors.ink3, fontSize: SMALL, fontVariant: ['tabular-nums'] }}
              numberOfLines={1}
            >
              {item.clock(now)}
            </Text>
          ) : null}
          {hasDetail ? (
            expanded ? (
              <ChevronDown size={16} color={colors.ink3} />
            ) : (
              <ChevronRight size={16} color={colors.ink3} />
            )
          ) : null}
        </Pressable>
        {inline.map((a) => (
          <Pressable
            key={a.id}
            testID={`${item.testID ?? item.id}-${a.id}`}
            accessibilityRole="button"
            accessibilityLabel={a.label}
            onPress={a.onPress}
            hitSlop={8}
          >
            <Text
              style={{
                color: a.danger ? colors.red : colors.leaf,
                fontSize: textMin,
                fontFamily: fonts.bodyMedium,
              }}
            >
              {a.label}
            </Text>
          </Pressable>
        ))}
      </View>
      {hasDetail && expanded ? (
        <View style={{ paddingLeft: 26, paddingBottom: space.sm, gap: space.sm }}>
          {item.detail}
          {item.actions && item.actions.length > 0 ? (
            <View style={{ flexDirection: 'row', gap: space.lg }}>
              {item.actions.map((a) => (
                <Pressable
                  key={a.id}
                  testID={`${item.testID ?? item.id}-${a.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={a.label}
                  onPress={() => {
                    a.onPress();
                    if (a.id !== 'stop') onClose();
                  }}
                  hitSlop={8}
                >
                  <Text
                    style={{
                      color: a.danger ? colors.red : colors.ink,
                      fontSize: textMin,
                      fontFamily: fonts.bodyMedium,
                    }}
                  >
                    {a.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function Heading({ title, children }: { title: string; children?: React.ReactNode }): ReactElement {
  const colors = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.md }}>
      <Text style={{ flex: 1, color: colors.ink3, fontSize: SMALL, fontFamily: fonts.bodyMedium }}>
        {title}
      </Text>
      {children}
    </View>
  );
}

/** Everything the slim line summarises, in full: Running first, then About this chat. */
export function StatusSheet({
  running,
  about,
  initialExpanded,
  onClose,
}: {
  running: StatusItem[];
  about: StatusItem[];
  initialExpanded: string | null;
  onClose: () => void;
}): ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  const now = useNow(true);
  const [expandedId, setExpandedId] = useState<string | null>(initialExpanded);
  const [showEnded, setShowEnded] = useState(false);
  const live = running.filter((i) => i.ended !== true);
  const ended = running.filter((i) => i.ended === true);
  const shown = showEnded ? running : live;
  const stoppable = live.filter((i) => i.kind === 'command' && i.stop !== undefined);

  const rows = (items: StatusItem[]): ReactElement[] =>
    items.map((item) => (
      <Row
        key={item.id}
        item={item}
        now={now}
        expanded={item.expanded ?? expandedId === item.id}
        onToggle={() => setExpandedId(expandedId === item.id ? null : item.id)}
        onClose={onClose}
      />
    ));

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable
        testID="status-sheet-backdrop"
        style={{ flex: 1, backgroundColor: colors.shade }}
        onPress={onClose}
      >
        <Pressable
          testID="status-sheet"
          onPress={() => {}}
          style={{
            marginTop: 'auto',
            maxHeight: '80%',
            backgroundColor: colors.bgElevated,
            borderTopLeftRadius: radii.lg,
            borderTopRightRadius: radii.lg,
            paddingHorizontal: space.lg,
            paddingTop: space.sm,
            paddingBottom: space.md + insets.bottom,
          }}
        >
          <View
            style={{
              alignSelf: 'center',
              width: 36,
              height: 4,
              borderRadius: 2,
              backgroundColor: colors.divider,
              marginBottom: space.xs,
            }}
          />
          <SheetProvider value={{ close: onClose }}>
            <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled>
              {shown.length > 0 ? (
                <>
                  <Heading title={`Running · ${live.length}`}>
                    {stoppable.length >= 2 ? (
                      <Pressable
                        testID="status-stop-all"
                        accessibilityRole="button"
                        accessibilityLabel="Stop all"
                        onPress={() => stoppable.forEach((i) => void i.stop?.())}
                        hitSlop={8}
                      >
                        <Text
                          style={{
                            color: colors.red,
                            fontSize: SMALL,
                            fontFamily: fonts.bodyMedium,
                          }}
                        >
                          Stop all
                        </Text>
                      </Pressable>
                    ) : null}
                  </Heading>
                  {rows(shown)}
                </>
              ) : null}
              {ended.length > 0 ? (
                <Pressable
                  testID="status-show-ended"
                  accessibilityRole="button"
                  onPress={() => setShowEnded(!showEnded)}
                  style={{ paddingVertical: space.sm }}
                >
                  <Text style={{ color: colors.ink3, fontSize: SMALL }}>
                    {showEnded ? 'Hide ended' : `Show ended (${ended.length})`}
                  </Text>
                </Pressable>
              ) : null}
              {about.length > 0 ? (
                <>
                  <Heading title="About this chat" />
                  {rows(about)}
                </>
              ) : null}
            </ScrollView>
          </SheetProvider>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
