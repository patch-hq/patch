// Every artifact and pad the chat has published, newest first; a tap opens exactly what its card would.

import React, { useState, type ReactElement } from 'react';
import { Text, TextInput, View } from 'react-native';
import { LayoutTemplate, PenLine } from 'lucide-react-native';
import type { ArtifactRef } from '@patch/wire';
import { radii, space, typography, useTheme } from '../../../lib/theme';
import { Row } from '../../ui/Row';
import { Paged } from './Paged';

/** Past this many a search box is worth its row. */
const SEARCH_FROM = 6;

export function ArtifactsSection({
  artifacts,
  onOpen,
}: {
  artifacts: ArtifactRef[];
  onOpen: (a: ArtifactRef) => void;
}): ReactElement {
  const colors = useTheme();
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = q ? artifacts.filter((a) => a.title.toLowerCase().includes(q)) : artifacts;
  return (
    <View testID="artifact-list" style={{ gap: space.sm }}>
      {artifacts.length >= SEARCH_FROM ? (
        <TextInput
          testID="artifact-list-search"
          accessibilityLabel="Search artifacts"
          placeholder="Search"
          placeholderTextColor={colors.ink3}
          value={query}
          onChangeText={setQuery}
          style={{
            ...typography.meta,
            color: colors.ink,
            paddingVertical: space.sm,
            paddingHorizontal: space.md,
            borderRadius: radii.sm,
            backgroundColor: colors.paperRaised,
          }}
        />
      ) : null}
      {shown.length === 0 ? (
        <Text style={{ ...typography.meta, color: colors.ink3 }}>No matches</Text>
      ) : (
        <Paged
          key={q}
          items={shown}
          render={(item) => {
            const Icon = item.ref?.kind === 'pad' ? PenLine : LayoutTemplate;
            return (
              <Row
                key={item.artifactId}
                testID="artifact-list-row"
                accessibilityLabel={item.title}
                onPress={() => onOpen(item)}
                leading={<Icon size={18} color={colors.leaf} />}
                title={item.title}
              />
            );
          }}
        />
      )}
    </View>
  );
}
