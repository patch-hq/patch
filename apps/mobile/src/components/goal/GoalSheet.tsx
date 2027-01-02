// The chat's goal as a bottom sheet over whatever is open (spec/15 § Goal). The chat's goal button, the
// menus and the long-press sheet all open it through `showGoal`; what was typed goes to the agent when it closes.

import React from 'react';
import { Pressable, Text } from 'react-native';
import { Trash2 } from 'lucide-react-native';
import { stepDone, type GoalSetView } from '@patch/wire';
import { clearGoal, createAccountStore, sendGoalEdit, useChatStore } from '@patch/client';
import { space, TAP_TARGET, typography, useTheme } from '../../lib/theme';
import { Sheet } from '../ui/Sheet';
import { SheetHeader } from '../ui/SheetHeader';
import { GoalOutline } from './GoalOutline';

const useGoalSheetStore = createAccountStore<{ chatId: string | null }>(() => ({ chatId: null }));
const close = (): void => useGoalSheetStore.setState({ chatId: null });

export const showGoal = (chatId: string): void => useGoalSheetStore.setState({ chatId });

export function GoalSheet(): React.ReactElement | null {
  const chatId = useGoalSheetStore((s) => s.chatId);
  return chatId === null ? null : <OpenGoal key={chatId} chatId={chatId} />;
}

const progress = ({ goals }: GoalSetView): string | null =>
  goals.length < 2 ? null : `${goals.filter(stepDone).length} of ${goals.length} done`;

function OpenGoal({ chatId }: { chatId: string }): React.ReactElement {
  const colors = useTheme();
  const set = useChatStore((s) => s.chats[chatId]?.goalSet ?? null);
  React.useEffect(() => () => sendGoalEdit(chatId), [chatId]);
  return (
    <Sheet testID="goal-sheet" onClose={close} scroll={false}>
      <SheetHeader
        title="Goal"
        action={
          set ? (
            <>
              <Text style={{ ...typography.secondary, color: colors.ink3 }}>{progress(set)}</Text>
              <Pressable
                testID="goal-clear-btn"
                accessibilityRole="button"
                accessibilityLabel="Clear goal"
                onPress={() => {
                  clearGoal(chatId);
                  close();
                }}
                style={{
                  width: TAP_TARGET,
                  height: TAP_TARGET,
                  marginVertical: -space.md,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Trash2 size={18} color={colors.ink3} />
              </Pressable>
            </>
          ) : null
        }
      />
      <GoalOutline chatId={chatId} set={set} onLeave={close} />
    </Sheet>
  );
}
