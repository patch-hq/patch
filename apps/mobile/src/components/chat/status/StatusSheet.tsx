import React, { useState, type ReactElement } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fonts, radii, space, typography, useTheme } from '../../../lib/theme';
import { useNow } from '../../CallParts';
import { Group } from '../../ui/Group';
import { SectionHeader } from '../../ui/SectionHeader';
import { SheetProvider } from './sheetContext';
import { StatusRow } from './StatusRow';
import type { StatusItem } from './types';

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
      <StatusRow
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
            backgroundColor: colors.paper,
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
                <View style={{ marginBottom: space.md }}>
                  <SectionHeader
                    title="Running"
                    meta={String(live.length)}
                    action={
                      stoppable.length >= 2 ? (
                        <Pressable
                          testID="status-stop-all"
                          accessibilityRole="button"
                          accessibilityLabel="Stop all"
                          onPress={() => stoppable.forEach((i) => void i.stop?.())}
                          hitSlop={8}
                        >
                          <Text
                            style={{
                              ...typography.meta,
                              color: colors.red,
                              fontFamily: fonts.bodyMedium,
                            }}
                          >
                            Stop all
                          </Text>
                        </Pressable>
                      ) : undefined
                    }
                  />
                  <Group>{rows(shown)}</Group>
                </View>
              ) : null}
              {ended.length > 0 ? (
                <Pressable
                  testID="status-show-ended"
                  accessibilityRole="button"
                  onPress={() => setShowEnded(!showEnded)}
                  style={{ paddingBottom: space.md }}
                >
                  <Text style={{ ...typography.meta, color: colors.ink3 }}>
                    {showEnded ? 'Hide ended' : `Show ended (${ended.length})`}
                  </Text>
                </Pressable>
              ) : null}
              {about.length > 0 ? (
                <View style={{ marginBottom: space.md }}>
                  <SectionHeader title="About this chat" />
                  <Group>{rows(about)}</Group>
                </View>
              ) : null}
            </ScrollView>
          </SheetProvider>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
