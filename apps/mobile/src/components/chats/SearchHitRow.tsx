// One Chats-tab search result (spec/03 § Chat search): the title with its match
// marked and a short time, two lines of the matched message, and a meta line.
// Tap opens the chat at the matched message and leaves the search as it was.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { ChatSearchHit } from '@patch/wire';
import { hitMetaLine, searchHitRoute } from '../../lib/chatSearch';
import { compactTime } from '../../lib/compactTime';
import { isGeneratedId } from '../../lib/labels';
import { Marked } from '../ui/Marked';
import { fonts, radii, space, typography, useTheme } from '../../lib/theme';

export const SearchHitRow = React.memo(function SearchHitRow({
  hit,
}: {
  hit: ChatSearchHit;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  // A raw generated id is never a title (spec/04 § Name).
  const name = hit.name !== null && !isGeneratedId(hit.name) ? hit.name : null;
  const title = name ?? hit.preview ?? 'New chat';
  const { snippet } = hit;
  return (
    <Pressable
      testID="chat-search-hit"
      onPress={() => router.push(searchHitRoute(hit))}
      accessibilityRole="button"
      accessibilityLabel={`Open chat ${title}`}
      style={{
        marginHorizontal: space.lg,
        marginBottom: space.sm,
        padding: space.md,
        backgroundColor: colors.paperRaised,
        borderColor: colors.lineSoft,
        borderWidth: 1,
        borderRadius: radii.radius,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: space.sm }}>
        <Text
          numberOfLines={1}
          style={{ ...typography.rowTitle, color: colors.ink, flex: 1, minWidth: 0 }}
        >
          {name !== null ? <Marked text={name} ranges={hit.nameHighlights} /> : title}
        </Text>
        <Text style={{ ...typography.meta, color: colors.ink3 }}>
          {compactTime(hit.lastUpdated)}
        </Text>
      </View>
      {snippet === null ? null : (
        <Text
          testID="chat-search-snippet"
          numberOfLines={2}
          style={{ ...typography.secondary, color: colors.ink2, marginTop: 2 }}
        >
          {snippet.role === 'user' ? <Text style={{ color: colors.ink3 }}>You: </Text> : null}
          <Marked text={snippet.text} ranges={snippet.highlights} />
        </Text>
      )}
      <Text numberOfLines={1} style={{ ...typography.meta, color: colors.ink3, marginTop: 2 }}>
        {hitMetaLine(hit)}
      </Text>
    </Pressable>
  );
});
