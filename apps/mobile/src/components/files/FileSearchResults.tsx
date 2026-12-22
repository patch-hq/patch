// What a search found (spec/15 § Files): files by name, then lines inside files.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { fonts, radii, space, typography, useTheme } from '../../lib/theme';
import { baseName, childPath } from '../../lib/filePaths';
import type { FileSearch } from '../../lib/useFileSearch';
import { FileRow } from './FileRow';
import { Section } from './Section';

export function FileSearchResults({
  search,
  root,
  onOpen,
}: {
  search: FileSearch;
  root: string;
  onOpen(path: string, line?: number): void;
}): React.ReactElement {
  const colors = useTheme();
  const abs = (rel: string): string => childPath(root, rel);
  const dir = (rel: string): string | undefined =>
    rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : undefined;
  return (
    <>
      {search.names.length > 0 ? (
        <Section title="Files">
          {search.names.map((rel) => (
            <FileRow
              key={rel}
              name={baseName(rel)}
              detail={dir(rel)}
              onPress={() => onOpen(abs(rel))}
            />
          ))}
        </Section>
      ) : null}
      {search.lines.length > 0 ? (
        <Section title="Inside files">
          {search.lines.map((m, i) => (
            <Pressable
              key={`${m.path}:${m.line}:${i}`}
              testID="search-hit"
              onPress={() => onOpen(abs(m.path), m.line)}
              style={{ paddingHorizontal: space.md + 2, paddingVertical: space.md }}
            >
              <Text numberOfLines={1} style={{ ...typography.rowTitle, color: colors.ink }}>
                {m.path}
              </Text>
              <Text numberOfLines={1} style={{ ...typography.code, color: colors.ink2 }}>
                <Text style={{ color: colors.inkFaint }}>{m.line} </Text>
                {m.preview.trim()}
              </Text>
            </Pressable>
          ))}
        </Section>
      ) : null}
      {search.truncated ? (
        <Text style={{ ...typography.meta, color: colors.ink3, padding: space.lg }}>
          More matches than shown. Narrow the search.
        </Text>
      ) : null}
      {search.error ? (
        <Text style={{ fontFamily: fonts.body, color: colors.red, padding: space.lg }}>
          {search.error}
        </Text>
      ) : null}
      {!search.searching &&
      !search.error &&
      search.names.length === 0 &&
      search.lines.length === 0 ? (
        <Text
          style={{
            fontFamily: fonts.body,
            color: colors.ink3,
            padding: space.lg,
            borderRadius: radii.md,
          }}
        >
          Nothing found
        </Text>
      ) : null}
      <View style={{ height: space.xl }} />
    </>
  );
}
