// SnoozeSheet — the one place a snooze is chosen on the phone, for a chat and for a
// whole project (spec/04 § Snooze, spec/15 § Snooze sheet). A bottom sheet with one
// list: choosing a row snoozes at once and the toast's Undo covers a mistake.
// "Pick a time…" and "Until done" on a chat with nothing to wait on open a step in
// the same sheet.
//
// The sheet pads past the system navigation bar once (`insets.bottom`) —
// portfolio CLAUDE.md § Android nav bar.

import React from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { ChevronLeft, Settings } from 'lucide-react-native';
import { useRouter, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { create } from 'zustand';
import { count } from '@patch/wire';
import type { ChatRow } from '../stores/types';
import { useChatStore } from '../stores/chatStore';
import { chatsInFolder, snooze } from '../lib/snoozeApply';
import { deriveChatTitle } from '../lib/labels';
import { radii, space, typography, useTheme } from '../lib/theme';
import { SnoozeCustomStep } from './SnoozeCustomStep';
import { SnoozeGoalStep } from './SnoozeGoalStep';
import { SnoozeList } from './SnoozeList';

type Step = 'list' | 'custom' | 'goal';

type SnoozeSheetTarget =
  | { kind: 'chat'; chatId: string; step?: Step }
  | { kind: 'project'; folder: string; name: string };

interface SheetState {
  target: SnoozeSheetTarget | null;
  open(target: SnoozeSheetTarget): void;
  close(): void;
}

export const useSnoozeSheetStore = create<SheetState>((set) => ({
  target: null,
  open: (target) => set({ target }),
  close: () => set({ target: null }),
}));

export function showSnoozeSheet(target: SnoozeSheetTarget): void {
  useSnoozeSheetStore.getState().open(target);
}

const TITLES: Record<Step, string> = {
  list: 'Snooze',
  custom: 'Pick a time',
  goal: 'Set goal to snooze',
};

export function SnoozeSheet(): React.ReactElement | null {
  const target = useSnoozeSheetStore((s) => s.target);
  return target === null ? null : <SheetBody target={target} />;
}

function SheetBody({ target }: { target: SnoozeSheetTarget }): React.ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const close = useSnoozeSheetStore((s) => s.close);
  const [step, setStep] = React.useState<Step>(
    target.kind === 'chat' ? (target.step ?? 'list') : 'list',
  );
  const toList = React.useCallback(() => setStep('list'), []);

  const chats = useChatStore.getState().chats;
  const isProject = target.kind === 'project';
  const targets: ChatRow[] = isProject
    ? chatsInFolder(Object.values(chats), target.folder)
    : chats[target.chatId]
      ? [chats[target.chatId]!]
      : [];
  const single = isProject ? null : (targets[0] ?? null);
  const name = isProject ? target.name : single ? deriveChatTitle(single) : '';

  const apply = (until: number): void => {
    close();
    snooze({ targets, until, name, scope: isProject ? 'set' : 'chat' });
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <Pressable
        testID="snooze-sheet-scrim"
        style={{ flex: 1, backgroundColor: colors.shade }}
        onPress={close}
      >
        <View style={{ flex: 1 }} />
        <Pressable
          testID="snooze-sheet"
          onPress={() => {}}
          style={{
            backgroundColor: colors.paperRaised,
            borderTopLeftRadius: radii.lg,
            borderTopRightRadius: radii.lg,
            paddingTop: space.lg,
            paddingHorizontal: space.lg,
            paddingBottom: space.md + insets.bottom,
            maxHeight: '90%',
          }}
        >
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: space.md }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.sm }}>
              <View style={{ flex: 1 }}>
                {step === 'list' ? null : (
                  <Pressable
                    testID="snooze-sheet-back"
                    accessibilityRole="button"
                    onPress={toList}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: space.xs }}
                  >
                    <ChevronLeft size={16} color={colors.ink3} />
                    <Text style={{ ...typography.secondary, color: colors.ink3 }}>Snooze</Text>
                  </Pressable>
                )}
                <Text
                  testID="snooze-sheet-title"
                  style={{ ...typography.title, color: colors.ink }}
                >
                  {TITLES[step]}
                </Text>
                <Text
                  testID="snooze-sheet-subtitle"
                  numberOfLines={1}
                  style={{ ...typography.meta, color: colors.ink3 }}
                >
                  {isProject ? `${name} · ${count(targets.length, 'chat')}` : name}
                </Text>
              </View>
              <Pressable
                testID="snooze-sheet-settings"
                accessibilityRole="button"
                accessibilityLabel="Snooze settings"
                hitSlop={8}
                onPress={() => {
                  close();
                  router.push('/settings/chats' as Href);
                }}
                style={{ padding: space.xs }}
              >
                <Settings size={20} color={colors.ink3} />
              </Pressable>
            </View>
            {step === 'list' ? (
              <SnoozeList
                row={single}
                onPick={apply}
                onGoal={() => setStep('goal')}
                onCustom={() => setStep('custom')}
              />
            ) : step === 'custom' ? (
              <SnoozeCustomStep onSnooze={apply} />
            ) : single ? (
              <SnoozeGoalStep row={single} name={name} onBack={toList} onDone={close} />
            ) : null}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
