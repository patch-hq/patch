// The sort sheet: the keys on offer, and a direction for the one in force. A
// lifecycle screen and the chat search each say which keys (spec/15 ## Lifecycle
// screens, ## Chats tab § Search).
import React from 'react';
import { View } from 'react-native';
import { SORT_FIELDS, type ChatSortKey, type SortOrder } from '@patch/wire';
import { space } from '../../lib/theme';
import { Sheet } from '../ui/Sheet';
import { Chip, PickRow, SheetTitle } from './SheetParts';

export function SortSheet({
  sorts,
  sort,
  onChange,
  onClose,
}: {
  sorts: readonly ChatSortKey[];
  sort: SortOrder;
  onChange: (sort: SortOrder) => void;
  onClose: () => void;
}): React.ReactElement {
  return (
    <Sheet testID="sort-sheet" onClose={onClose}>
      <SheetTitle title="Sort by" onDone={onClose} />
      {sorts.map((by) => {
        const { label, firstDir, dirLabels } = SORT_FIELDS[by];
        const on = sort.by === by;
        return (
          <View key={by}>
            <PickRow
              testID={`sort-${by}`}
              label={label}
              checked={on}
              onPress={() => onChange({ by, dir: firstDir })}
            />
            {on && dirLabels !== null ? (
              <View style={{ flexDirection: 'row', gap: space.sm, paddingBottom: space.sm }}>
                {([firstDir, firstDir === 'asc' ? 'desc' : 'asc'] as const).map((dir) => (
                  <Chip
                    key={dir}
                    testID={`sort-dir-${dir}`}
                    label={dirLabels[dir]}
                    active={sort.dir === dir}
                    onPress={() => onChange({ by, dir })}
                  />
                ))}
              </View>
            ) : null}
          </View>
        );
      })}
    </Sheet>
  );
}
