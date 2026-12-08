// SnoozeGoalDraft — "Snooze until complete" on a chat with no goal (spec/04 § Snooze).
// The goal is what brings the chat back, so the host drafts one from the conversation and it is
// offered here to accept or edit. Nothing is set until "Set goal and snooze".
//
// The sheet pads past the system navigation bar once (`insets.bottom`) —
// portfolio CLAUDE.md § Android nav bar.

import React from 'react';
import { Modal, Pressable, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SNOOZE_UNTIL_COMPLETE, errorCopy } from '@patch/wire';
import { api } from '../api/rest';
import { useChatStore } from '../stores/chatStore';
import { useUiStore } from '../stores/uiStore';
import { applySnoozeSet } from '../lib/snoozeApply';
import { useSnoozeGoalDraftStore } from '../lib/snoozeGoalDraftStore';
import { deriveChatTitle } from '../lib/labels';
import { radii, space, typography, useTheme } from '../lib/theme';

export function SnoozeGoalDraft(): React.ReactElement | null {
  const chatId = useSnoozeGoalDraftStore((s) => s.chatId);
  return chatId === null ? null : <DraftBody chatId={chatId} />;
}

function DraftBody({ chatId }: { chatId: string }): React.ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  const close = useSnoozeGoalDraftStore((s) => s.close);
  const [text, setText] = React.useState<string | null>(null);

  React.useEffect(() => {
    let live = true;
    api
      .draftGoal(chatId)
      .then((r) => {
        if (live) setText(r.goal);
      })
      .catch((err: Error) => {
        if (!live) return;
        useUiStore.getState().pushError(errorCopy.failed('draft goal'), { detail: err.message });
        close();
      });
    return () => {
      live = false;
    };
  }, [chatId, close]);

  const goal = (text ?? '').trim();

  const confirm = (): void => {
    const row = useChatStore.getState().chats[chatId];
    if (goal === '' || !row) return;
    close();
    useChatStore.getState().setGoal(chatId, goal);
    // Snooze only once the host has the goal: "until complete" waits on it.
    void api
      .setGoal(chatId, goal)
      .then(() =>
        applySnoozeSet({
          targets: [useChatStore.getState().chats[chatId] ?? row],
          until: SNOOZE_UNTIL_COMPLETE,
          name: deriveChatTitle(row),
          isProject: false,
        }),
      )
      .catch((err: Error) => {
        useChatStore.getState().setGoal(chatId, null);
        useUiStore.getState().pushError(errorCopy.failed('set goal'), { detail: err.message });
      });
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <Pressable
        testID="snooze-goal-scrim"
        style={{ flex: 1, backgroundColor: colors.shade }}
        onPress={close}
      >
        <View style={{ flex: 1 }} />
        <Pressable
          testID="snooze-goal-draft"
          onPress={() => {}}
          style={{
            backgroundColor: colors.paperRaised,
            borderTopLeftRadius: radii.lg,
            borderTopRightRadius: radii.lg,
            padding: space.lg,
            paddingBottom: space.md + insets.bottom,
            gap: space.md,
          }}
        >
          <Text style={{ ...typography.title, color: colors.ink }}>
            {text === null ? 'Drafting a goal…' : 'Goal'}
          </Text>
          {text === null ? null : (
            <TextInput
              testID="snooze-goal-input"
              accessibilityLabel="Goal"
              value={text}
              onChangeText={setText}
              multiline
              autoFocus
              style={{
                ...typography.body,
                color: colors.ink,
                minHeight: 96,
                textAlignVertical: 'top',
                paddingVertical: space.sm,
                paddingHorizontal: space.md,
                borderRadius: radii.sm,
                borderWidth: 1,
                borderColor: colors.divider,
              }}
            />
          )}
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Pressable
              testID="snooze-goal-cancel"
              accessibilityRole="button"
              onPress={close}
              style={{ paddingVertical: space.md, paddingRight: space.lg }}
            >
              <Text style={{ ...typography.label, color: colors.ink3 }}>Cancel</Text>
            </Pressable>
            <View style={{ flex: 1 }} />
            {text === null ? null : (
              <Pressable
                testID="snooze-goal-confirm"
                accessibilityRole="button"
                accessibilityState={{ disabled: goal === '' }}
                disabled={goal === ''}
                onPress={confirm}
                style={{
                  paddingHorizontal: space.lg,
                  paddingVertical: space.md,
                  borderRadius: radii.md,
                  backgroundColor: colors.ink,
                  opacity: goal === '' ? 0.4 : 1,
                }}
              >
                <Text style={{ ...typography.label, color: colors.paperRaised }}>
                  Set goal and snooze
                </Text>
              </Pressable>
            )}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
