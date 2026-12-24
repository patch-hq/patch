// SnoozeSheet — the one place a snooze is chosen on the phone, for a chat and for a
// whole project (spec/04 § Snooze, spec/15 § Snooze sheet). A bottom sheet with one
// list: choosing a row snoozes at once and the toast's Undo covers a mistake.
// "Pick a time…" opens a step in the same sheet.

import React from 'react';
import { Pressable, Text } from 'react-native';
import { ChevronLeft, Settings } from 'lucide-react-native';
import { useRouter, type Href } from 'expo-router';
import { createAccountStore } from '@patch/client';
import {
  SNOOZE_TITLES,
  describeSnoozeTarget,
  snoozeTargetRows,
  useChatStore,
  type SnoozeStep,
  type SnoozeTarget,
} from '@patch/client';
import { snooze } from '../lib/snoozeApply';
import { deriveChatTitle } from '../lib/labels';
import { space, typography, useTheme } from '../lib/theme';
import { Sheet } from './ui/Sheet';
import { SheetHeader } from './ui/SheetHeader';
import { SnoozeCustomStep } from './SnoozeCustomStep';
import { SnoozeList } from './SnoozeList';

interface SheetState {
  target: SnoozeTarget | null;
  open(target: SnoozeTarget): void;
  close(): void;
}

export const useSnoozeSheetStore = createAccountStore<SheetState>((set) => ({
  target: null,
  open: (target) => set({ target }),
  close: () => set({ target: null }),
}));

export function showSnoozeSheet(target: SnoozeTarget): void {
  useSnoozeSheetStore.getState().open(target);
}

export function SnoozeSheet(): React.ReactElement | null {
  const target = useSnoozeSheetStore((s) => s.target);
  return target === null ? null : <SheetBody target={target} />;
}

function SheetBody({ target }: { target: SnoozeTarget }): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const close = useSnoozeSheetStore((s) => s.close);
  const [step, setStep] = React.useState<SnoozeStep>('list');
  const toList = React.useCallback(() => setStep('list'), []);

  const rows = snoozeTargetRows(useChatStore.getState().chats, target);
  const { name, subtitle } = describeSnoozeTarget(target, rows, deriveChatTitle);

  const apply = (until: number): void => {
    close();
    snooze({ targets: rows, until, name });
  };

  return (
    <Sheet testID="snooze-sheet" onClose={close}>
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
      <SheetHeader
        testID="snooze-sheet-title"
        title={SNOOZE_TITLES[step]}
        action={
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
        }
      />
      <Text
        testID="snooze-sheet-subtitle"
        numberOfLines={1}
        style={{ ...typography.meta, color: colors.ink3 }}
      >
        {subtitle}
      </Text>
      {step === 'list' ? (
        <SnoozeList onPick={apply} onCustom={() => setStep('custom')} />
      ) : (
        <SnoozeCustomStep onPick={apply} />
      )}
    </Sheet>
  );
}
