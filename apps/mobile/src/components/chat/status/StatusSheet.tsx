import React, { useRef, useState, type ReactElement } from 'react';
import { Modal, Pressable, ScrollView, Text, View, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { STATUS_ORDER, isLiveKind, type ArtifactRef } from '@patch/wire';
import { fonts, radii, space, typography, useTheme } from '../../../lib/theme';
import { useNow } from '../../CallParts';
import { Group } from '../../ui/Group';
import { SectionHeader } from '../../ui/SectionHeader';
import { ArtifactsSection } from './ArtifactsSection';
import { Paged } from './Paged';
import { SheetProvider } from './sheetContext';
import { StatusRow } from './StatusRow';
import type { StatusItem } from './types';

const TITLE: Record<string, string> = {
  goal: 'Goal',
  tasks: 'Tasks',
  reminder: 'Reminder',
  wake: 'Wake',
  parent: 'Started by',
  job: 'Job',
  context: 'Provider context',
};
const titleOf = (id: string): string => TITLE[id] ?? 'State';

/** Consecutive items under one title share a section. */
function sectionsOf(items: StatusItem[]): Array<{ title: string; items: StatusItem[] }> {
  const out: Array<{ title: string; items: StatusItem[] }> = [];
  for (const item of items) {
    const title = titleOf(item.id);
    const last = out[out.length - 1];
    if (last?.title === title) last.items.push(item);
    else out.push({ title, items: [item] });
  }
  return out;
}

const ARTIFACT_RANK = STATUS_ORDER.indexOf('artifact');
const ranksBeforeArtifacts = (item: StatusItem): boolean => {
  const rank = (STATUS_ORDER as readonly string[]).indexOf(item.id);
  return rank >= 0 && rank < ARTIFACT_RANK;
};

/** One section of the sheet; the one the sheet was opened at is scrolled to the top. */
function Section({
  scrollTo,
  focused,
  children,
}: {
  scrollTo: (y: number) => void;
  focused: boolean;
  children: React.ReactNode;
}): ReactElement {
  return (
    <View
      style={{ marginBottom: space.md }}
      onLayout={focused ? (e) => scrollTo(e.nativeEvent.layout.y) : undefined}
    >
      {children}
    </View>
  );
}

/** Everything the strip summarises, in full, one section per thing in `STATUS_ORDER`. */
export function StatusSheet({
  running,
  about,
  artifacts,
  focus,
  onOpenArtifact,
  onClose,
}: {
  running: StatusItem[];
  about: StatusItem[];
  artifacts: ArtifactRef[];
  /** The kind of the chip that opened the sheet; an about item of that id starts expanded. */
  focus: string;
  onOpenArtifact: (a: ArtifactRef) => void;
  onClose: () => void;
}): ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  const now = useNow(true);
  const scroll = useRef<ScrollViewInstance>(null);
  const [expandedId, setExpandedId] = useState<string | null>(focus);
  const [showEnded, setShowEnded] = useState(false);
  const live = running.filter((i) => i.ended !== true);
  const ended = running.filter((i) => i.ended === true);
  const shown = showEnded ? running : live;
  const stoppable = live.filter((i) => i.kind === 'command' && i.stop !== undefined);
  const scrollTo = (y: number): void => scroll.current?.scrollTo({ y, animated: false });

  const renderRow = (item: StatusItem): ReactElement => (
    <StatusRow
      key={item.id}
      item={item}
      now={now}
      expanded={item.expanded ?? expandedId === item.id}
      onToggle={() => setExpandedId(expandedId === item.id ? null : item.id)}
      onClose={onClose}
    />
  );

  const renderAbout = (items: StatusItem[]): ReactElement[] =>
    sectionsOf(items).map((section) => (
      <Section
        key={section.title}
        scrollTo={scrollTo}
        focused={section.items.some((i) => i.id === focus)}
      >
        <SectionHeader title={section.title} />
        <Group>{section.items.map(renderRow)}</Group>
      </Section>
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
            <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
              {shown.length > 0 ? (
                <Section scrollTo={scrollTo} focused={isLiveKind(focus)}>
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
                  <Paged key={String(showEnded)} items={shown} render={renderRow} />
                </Section>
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
              {renderAbout(about.filter(ranksBeforeArtifacts))}
              {artifacts.length > 0 ? (
                <Section scrollTo={scrollTo} focused={focus === 'artifact'}>
                  <SectionHeader title="Artifacts" meta={String(artifacts.length)} />
                  <ArtifactsSection
                    artifacts={artifacts}
                    onOpen={(a) => {
                      onClose();
                      onOpenArtifact(a);
                    }}
                  />
                </Section>
              ) : null}
              {renderAbout(about.filter((i) => !ranksBeforeArtifacts(i)))}
            </ScrollView>
          </SheetProvider>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
