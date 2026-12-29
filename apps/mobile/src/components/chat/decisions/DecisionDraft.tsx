// The draft an agent put on a card for the user to approve, with an edit control that turns it into a field in place.

import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { Pencil } from 'lucide-react-native';
import type { DecisionDraft as Draft } from '@patch/wire';
import { useDeckStore } from '@patch/client';
import { fonts, radii, space, textMin, useTheme } from '../../../lib/theme';

export function DecisionDraft({
  chatId,
  cardId,
  draft,
}: {
  chatId: string;
  cardId: string;
  draft: Draft;
}): React.ReactElement {
  const colors = useTheme();
  const edited = useDeckStore((s) => s.decks[chatId]?.drafts[cardId]);
  const [editing, setEditing] = React.useState(false);
  const text = edited ?? draft.text;
  const body = {
    paddingHorizontal: space.md,
    paddingBottom: space.md,
    fontSize: 15,
    lineHeight: 22,
    color: colors.ink,
    fontFamily: fonts.body,
  };
  return (
    <View
      testID="decision-draft"
      style={{
        borderWidth: 1,
        borderColor: colors.divider,
        borderRadius: radii.radius + 2,
        backgroundColor: colors.paper,
      }}
    >
      <View
        style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: space.md, gap: space.sm }}
      >
        <Text style={{ flex: 1, color: colors.ink3, fontSize: textMin }}>
          {draft.label}
          {text !== draft.text ? ' · Edited' : ''}
        </Text>
        <Pressable
          testID="decision-draft-edit"
          accessibilityRole="button"
          accessibilityLabel="Edit the draft"
          accessibilityState={{ expanded: editing }}
          onPress={() => setEditing(!editing)}
          style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
        >
          <Pencil size={18} color={colors.ink2} />
        </Pressable>
      </View>
      {editing ? (
        <TextInput
          testID="decision-draft-input"
          multiline
          autoFocus
          value={text}
          onChangeText={(t) => useDeckStore.getState().setDraft(chatId, cardId, t)}
          style={{ ...body, textAlignVertical: 'top' }}
        />
      ) : (
        <Text testID="decision-draft-text" style={body}>
          {text}
        </Text>
      )}
    </View>
  );
}
