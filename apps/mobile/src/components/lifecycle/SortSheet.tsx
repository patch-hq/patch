// The sort sheet (spec/15 ## Lifecycle screens): the keys the view offers, and a
// direction for the one in force. Relevance is not a choice: a search is ranked
// unless a key is picked.
import React from 'react';
import { View } from 'react-native';
import {
  SECTION_VIEWS,
  SORT_FIELDS,
  sortOfView,
  type ChatQuery,
  type ChatSortKey,
  type ViewKind,
} from '@patch/wire';
import { space } from '../../lib/theme';
import { BottomSheet } from '../BottomSheet';
import { Chip, PickRow, SheetTitle } from './SheetParts';

export function SortSheet({
  kind,
  query,
  onChange,
  onClose,
}: {
  kind: ViewKind;
  query: ChatQuery;
  onChange: (q: ChatQuery) => void;
  onClose: () => void;
}): React.ReactElement {
  const current = sortOfView(kind, query);
  const choose = (by: Exclude<ChatSortKey, 'relevance'>, dir: 'asc' | 'desc'): void =>
    onChange({ ...query, sort: { by, dir } });
  return (
    <BottomSheet testID="sort-sheet" onClose={onClose}>
      <SheetTitle title="Sort by" onDone={onClose} />
      {SECTION_VIEWS[kind].sorts.map((by) => {
        const field = SORT_FIELDS[by];
        const on = current.by === by;
        return (
          <View key={by}>
            <PickRow
              testID={`sort-${by}`}
              label={field.label}
              checked={on}
              onPress={() => choose(by, field.firstDir)}
            />
            {on ? (
              <View style={{ flexDirection: 'row', gap: space.sm, paddingBottom: space.sm }}>
                {[field.firstDir, field.firstDir === 'asc' ? 'desc' : 'asc'].map((dir) => (
                  <Chip
                    key={dir}
                    testID={`sort-dir-${dir}`}
                    label={field.dirLabels[dir as 'asc' | 'desc']}
                    active={current.dir === dir}
                    onPress={() => choose(by, dir as 'asc' | 'desc')}
                  />
                ))}
              </View>
            ) : null}
          </View>
        );
      })}
    </BottomSheet>
  );
}
