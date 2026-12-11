import React from 'react';
import { ArrowUp, Pencil, X } from 'lucide-react-native';
import { Pressable, View } from 'react-native';
import {
  QUEUE_EDIT_LABEL,
  QUEUE_PROMOTE_LABEL,
  QUEUE_REMOVE_LABEL,
  modelHasCapability,
} from '@patch/wire';
import type { ChatEventEntry } from '../../../stores/chatStore';
import { promoteMessage, unqueueMessage } from '../../../lib/queuedActions';
import { useTheme } from '../../../lib/theme';

/** A queued message's control: a 38×44 touch target. */
const QUEUED_TOOL = {
  width: 38,
  height: 44,
  alignItems: 'center',
  justifyContent: 'center',
} as const;

/**
 * A parked turn's controls, left of its bubble: promote (send this and every message above it now),
 * edit and remove. No status text; the group's accessible label says when it goes in.
 */
export function QueuedTools({
  chatId,
  entry,
  model,
  label,
  hint,
  editing,
  onEdit,
}: {
  chatId: string;
  entry: ChatEventEntry;
  model: string | undefined;
  label: string;
  hint: string;
  editing: boolean;
  onEdit: ((localId: string, text: string | null) => void) | undefined;
}): React.ReactElement {
  const colors = useTheme();
  const localId = entry.localId;
  return (
    <View
      testID="queued-tools"
      accessible
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 0 }}
    >
      {localId && modelHasCapability(model, 'interrupt') ? (
        <Pressable
          testID="queued-promote"
          accessibilityRole="button"
          accessibilityLabel={QUEUE_PROMOTE_LABEL}
          onPress={() => promoteMessage(chatId, localId)}
          style={QUEUED_TOOL}
        >
          <ArrowUp size={18} color={colors.ink3} />
        </Pressable>
      ) : null}
      {localId && onEdit && !editing ? (
        <Pressable
          testID="queued-edit"
          accessibilityRole="button"
          accessibilityLabel={QUEUE_EDIT_LABEL}
          onPress={() => onEdit(localId, entry.content ?? '')}
          style={QUEUED_TOOL}
        >
          <Pencil size={17} color={colors.ink3} />
        </Pressable>
      ) : null}
      {localId ? (
        <Pressable
          testID="queued-remove"
          accessibilityRole="button"
          accessibilityLabel={QUEUE_REMOVE_LABEL}
          onPress={() => unqueueMessage(chatId, localId)}
          style={QUEUED_TOOL}
        >
          <X size={18} color={colors.ink3} />
        </Pressable>
      ) : null}
    </View>
  );
}
