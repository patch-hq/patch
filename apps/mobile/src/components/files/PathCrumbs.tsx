// The path of a folder with every segment tappable, from `/` (spec/15 § Files).

import React from 'react';
import { Pressable, ScrollView, Text } from 'react-native';
import { crumbs } from '../../lib/filePaths';
import { space, typography, useTheme } from '../../lib/theme';

export function PathCrumbs({
  path,
  home,
  onOpen,
}: {
  path: string;
  home: string | null;
  onOpen(path: string): void;
}): React.ReactElement {
  const colors = useTheme();
  const parts = crumbs(path, home);
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      testID="path-crumbs"
      style={{ flexGrow: 0 }}
      contentContainerStyle={{
        alignItems: 'center',
        paddingHorizontal: space.lg,
        paddingVertical: space.sm,
      }}
    >
      {parts.map((c, i) => {
        const last = i === parts.length - 1;
        return (
          <React.Fragment key={c.path}>
            {i > 1 ? (
              <Text style={{ ...typography.meta, color: colors.ink3 }}> / </Text>
            ) : i === 1 ? (
              <Text> </Text>
            ) : null}
            <Pressable
              testID={`crumb-${c.path}`}
              accessibilityRole="button"
              accessibilityLabel={c.label}
              hitSlop={8}
              onPress={() => onOpen(c.path)}
            >
              <Text
                style={{
                  ...typography.meta,
                  color: last ? colors.ink : colors.ink3,
                  fontFamily: last ? typography.rowTitle.fontFamily : typography.meta.fontFamily,
                  textDecorationLine: last ? 'none' : 'underline',
                }}
              >
                {c.label}
              </Text>
            </Pressable>
          </React.Fragment>
        );
      })}
    </ScrollView>
  );
}
