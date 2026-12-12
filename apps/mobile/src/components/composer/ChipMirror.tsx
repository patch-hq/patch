import React from 'react';
import { ScrollView, Text } from 'react-native';
import { COMPOSER_MAX_HEIGHT, COMPOSER_MIN_HEIGHT } from '../../lib/composerHeight';
import type { ChipToken } from '../../lib/skillAutocomplete';
import { space, useTheme } from '../../lib/theme';
import { FIELD_TEXT } from './metrics';

/**
 * The draft drawn back over a text-transparent input with each completed
 * `/<skill>` boxed and tappable (spec/15 § Skill autocomplete). The real input
 * keeps the caret and every editing gesture.
 */
export function ChipMirror({
  body,
  chips,
  isProviderCommand,
  onPreview,
  scrollY,
  padLeft,
  padRight,
}: {
  body: string;
  chips: ChipToken[];
  isProviderCommand(name: string): boolean;
  onPreview(name: string): void;
  scrollY: number;
  padLeft: number;
  padRight: number;
}): React.ReactElement {
  const colors = useTheme();
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  chips.forEach((chip, i) => {
    if (chip.start > cursor)
      nodes.push(<Text key={`t${i}`}>{body.slice(cursor, chip.start)}</Text>);
    nodes.push(
      <Text
        key={`c${i}`}
        testID="composer-chip"
        onPress={() => onPreview(chip.name)}
        style={{
          backgroundColor: colors.divider,
          color: isProviderCommand(chip.name) ? colors.amber : colors.leaf,
          borderRadius: 4,
        }}
      >
        {`/${chip.name}`}
      </Text>,
    );
    cursor = chip.end;
  });
  if (cursor < body.length) nodes.push(<Text key="tail">{body.slice(cursor)}</Text>);
  // A ScrollView, not a capped View: inside a View with a maxHeight the text is
  // laid out no taller than the cap, so once the input scrolls, the lines past
  // the cap are missing from the mirror. A ScrollView's content takes its full
  // height; the mirror follows the input's scroll and never scrolls itself.
  return (
    <ScrollView
      pointerEvents="box-none"
      scrollEnabled={false}
      showsVerticalScrollIndicator={false}
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        top: 0,
        minHeight: COMPOSER_MIN_HEIGHT,
        maxHeight: COMPOSER_MAX_HEIGHT,
      }}
    >
      <Text
        testID="chip-mirror"
        style={{
          paddingLeft: padLeft + 1,
          paddingRight: padRight + 1,
          paddingVertical: space.sm + 1,
          ...FIELD_TEXT,
          color: colors.ink,
          transform: [{ translateY: -scrollY }],
        }}
      >
        {nodes}
      </Text>
    </ScrollView>
  );
}
