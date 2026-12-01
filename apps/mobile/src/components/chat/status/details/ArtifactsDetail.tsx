// Every artifact the chat has published, newest first; a tap opens exactly what its card would.

import React, { useState, type ReactElement } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { LayoutTemplate } from 'lucide-react-native';
import type { ArtifactRow } from '../../../../lib/artifacts';
import { radii, space, textMin, useTheme } from '../../../../lib/theme';
import { useCloseSheet } from '../sheetContext';

/** Past this many a search box is worth its row. */
const SEARCH_FROM = 6;

export function ArtifactsDetail({
  artifacts,
  onOpen,
}: {
  artifacts: ArtifactRow[];
  onOpen: (a: ArtifactRow) => void;
}): ReactElement {
  const colors = useTheme();
  const close = useCloseSheet();
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = q ? artifacts.filter((a) => a.title.toLowerCase().includes(q)) : artifacts;
  return (
    <View testID="artifact-list" style={{ gap: space.xs }}>
      {artifacts.length >= SEARCH_FROM ? (
        <TextInput
          testID="artifact-list-search"
          accessibilityLabel="Search artifacts"
          placeholder="Search"
          placeholderTextColor={colors.ink3}
          value={query}
          onChangeText={setQuery}
          style={{
            color: colors.ink,
            fontSize: textMin,
            paddingVertical: space.xs,
            paddingHorizontal: space.md,
            borderRadius: radii.sm,
            borderWidth: 1,
            borderColor: colors.divider,
          }}
        />
      ) : null}
      {shown.length === 0 ? <Text style={{ color: colors.ink3 }}>No matches</Text> : null}
      {shown.map((item) => (
        <Pressable
          key={item.artifactId}
          testID="artifact-list-row"
          accessibilityRole="button"
          accessibilityLabel={item.title}
          onPress={() => {
            close();
            onOpen(item);
          }}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.sm,
            paddingVertical: space.sm,
          }}
        >
          <LayoutTemplate size={16} color={colors.ink2} />
          <Text numberOfLines={2} style={{ color: colors.ink, fontSize: textMin, flex: 1 }}>
            {item.title}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
