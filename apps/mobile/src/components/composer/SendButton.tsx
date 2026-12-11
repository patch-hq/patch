import React from 'react';
import { ActivityIndicator, Pressable, Text } from 'react-native';
import { Send, Square } from 'lucide-react-native';
import { radii, typography, useTheme } from '../../lib/theme';
import { SendMenu } from './SendMenu';
import { SEND_SIZE } from './metrics';
import type { ComposerEdit } from './useComposerDraft';
import type { SendPipeline } from './useSendPipeline';

/** Send, Stop, or in an edit composer Cancel and Save. */
export function SendButton({
  send,
  edit,
}: {
  send: SendPipeline;
  edit: ComposerEdit | undefined;
}): React.ReactElement {
  const colors = useTheme();
  const [menuOpen, setMenuOpen] = React.useState(false);
  const circle = {
    width: SEND_SIZE,
    height: SEND_SIZE,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    borderRadius: radii.pill,
  };
  if (edit) {
    return (
      <>
        <Pressable
          testID="queued-edit-cancel"
          accessibilityRole="button"
          accessibilityLabel="Cancel edit"
          onPress={edit.onCancel}
          hitSlop={8}
        >
          <Text style={{ ...typography.meta, color: colors.ink3 }}>Cancel</Text>
        </Pressable>
        <Pressable
          testID="queued-edit-save"
          accessibilityRole="button"
          accessibilityLabel="Save edit"
          onPress={send.submit}
          hitSlop={8}
        >
          <Text style={{ ...typography.meta, color: colors.leaf, fontWeight: '600' }}>Save</Text>
        </Pressable>
      </>
    );
  }
  if (send.showStop) {
    return (
      <Pressable
        testID="composer-stop"
        onPress={send.stop}
        disabled={send.linkDown}
        style={({ pressed }) => ({
          ...circle,
          backgroundColor: send.linkDown ? colors.divider : pressed ? colors.inkFaint : colors.ink2,
        })}
        accessibilityRole="button"
        accessibilityLabel={
          send.linkDown ? `Stop unavailable — ${send.linkReason ?? 'disconnected'}` : 'Stop turn'
        }
      >
        <Square size={14} color={colors.paperRaised} fill={colors.paperRaised} />
      </Pressable>
    );
  }
  return (
    <>
      <Pressable
        onPress={send.submit}
        onLongPress={send.menu ? () => setMenuOpen(true) : undefined}
        disabled={send.sendDisabled}
        style={({ pressed }) => ({
          ...circle,
          backgroundColor: send.looksInactive
            ? colors.divider
            : pressed
              ? colors.leafSoft
              : colors.leaf,
        })}
        accessibilityRole="button"
        accessibilityLabel={send.sendLabel()}
      >
        {send.busy ? (
          <ActivityIndicator size="small" color={colors.onAccent} />
        ) : (
          <Send size={18} color={colors.onAccent} />
        )}
      </Pressable>
      {send.menu ? (
        <SendMenu
          visible={menuOpen}
          menu={send.menu}
          send={send}
          onDismiss={() => setMenuOpen(false)}
        />
      ) : null}
    </>
  );
}
