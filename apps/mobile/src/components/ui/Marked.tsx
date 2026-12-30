import React from 'react';
import { Text } from 'react-native';
import { highlightSegments, type ChatSearchRange } from '@patch/wire';
import { fonts, useTheme } from '../../lib/theme';

/** Text with its matched runs marked, for use inside a Text. */
export function Marked({
  text,
  ranges,
}: {
  text: string;
  ranges: readonly ChatSearchRange[];
}): React.ReactElement {
  const colors = useTheme();
  return (
    <>
      {highlightSegments(text, ranges).map((seg, i) =>
        seg.marked ? (
          <Text
            key={i}
            testID="chat-search-mark"
            style={{
              fontFamily: fonts.bodyBold,
              color: colors.leafSoft,
              backgroundColor: colors.accentTint,
            }}
          >
            {seg.text}
          </Text>
        ) : (
          <Text key={i}>{seg.text}</Text>
        ),
      )}
    </>
  );
}
