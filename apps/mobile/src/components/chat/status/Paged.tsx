import React, { useState, type ReactElement } from 'react';
import { Pressable, Text } from 'react-native';
import { space, typography, useTheme } from '../../../lib/theme';
import { Group } from '../../ui/Group';

const PAGE = 25;

/** A card of rows drawn a page at a time, so a hundred rows are never all mounted at once. */
export function Paged<T>({
  items,
  render,
}: {
  items: readonly T[];
  render: (item: T) => ReactElement;
}): ReactElement {
  const colors = useTheme();
  const [shown, setShown] = useState(PAGE);
  return (
    <>
      <Group>{items.slice(0, shown).map(render)}</Group>
      {items.length > shown ? (
        <Pressable
          testID="status-show-more"
          accessibilityRole="button"
          onPress={() => setShown(shown + PAGE)}
          style={{ paddingVertical: space.sm }}
        >
          <Text style={{ ...typography.meta, color: colors.ink3 }}>
            Show {Math.min(PAGE, items.length - shown)} more
          </Text>
        </Pressable>
      ) : null}
    </>
  );
}
