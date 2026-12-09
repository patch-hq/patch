import React from 'react';
import { type FlatListProps, View } from 'react-native';
import type { TimelineRow } from '../../lib/transcriptRows';
import { space } from '../../lib/theme';

/** The list's padding: the first row sits this far from the end the list starts at. */
export const LIST_PADDING = space.lg;

// A row nobody has laid out yet is taken to be this tall. Left to itself the list guesses it as the average of
// the rows it has measured, which changes with every row measured, and every row it places by the guess (so
// everything in a stretch scrolled through unseen) moves with it: the list jumps, blinks and loops.
const UNSEEN_ROW_HEIGHT = 160;

type CellProps = React.ComponentProps<
  NonNullable<FlatListProps<TimelineRow>['CellRendererComponent']>
>;

/**
 * Where each row sits, for the list's `getItemLayout`: its height once it has been laid out, the same fixed
 * guess until then. A row's position depends only on the rows before it, so laying one out never moves what
 * the reader has in front of them.
 */
export function createRowGeometry() {
  const seen = new Map<string, number>();
  let rows: ArrayLike<TimelineRow> | null | undefined;
  let tops: number[] = [];
  const heightOf = (row: TimelineRow): number => seen.get(row.key) ?? UNSEEN_ROW_HEIGHT;

  const geometry = {
    /** Called when a row is laid out at a height it was not known by. */
    onSeen: (_key: string): void => {},
    hasSeen: (key: string): boolean => seen.has(key),
    reset(): void {
      seen.clear();
      rows = null;
    },
    getItemLayout(data: ArrayLike<TimelineRow> | null | undefined, index: number) {
      if (data !== rows) {
        rows = data;
        tops = [LIST_PADDING];
      }
      while (tops.length <= index)
        tops.push(tops[tops.length - 1]! + heightOf(data![tops.length - 1]!));
      return { length: heightOf(data![index]!), offset: tops[index]!, index };
    },
    /** A cell that reports its height to the geometry as well as to the list. */
    Cell({ item, children, onLayout, ...rest }: CellProps): React.ReactElement {
      return (
        <View
          {...rest}
          onLayout={(e) => {
            const height = e.nativeEvent.layout.height;
            if (seen.get(item.key) !== height) {
              seen.set(item.key, height);
              rows = null;
              geometry.onSeen(item.key);
            }
            onLayout?.(e);
          }}
        >
          {children}
        </View>
      );
    },
  };
  return geometry;
}
