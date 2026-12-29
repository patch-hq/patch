// A folder's entries, folders first then A→Z, in a virtualised list so a folder of ten thousand stays quick.

import React from 'react';
import { FlatList, View } from 'react-native';
import type { HostFilesEntry } from '@patch/wire';
import { childPath, formatSize } from '../../lib/filePaths';
import { radii, space, useTheme } from '../../lib/theme';
import { FileRow, ROW_HEIGHT } from './FileRow';

/** Folders first, then files, each A→Z with digits in order (`file2` before `file10`). */
export function sortEntries(entries: readonly HostFilesEntry[]): HostFilesEntry[] {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const rank = (e: HostFilesEntry): number => (e.type === 'dir' ? 0 : 1);
  return [...entries].sort((a, b) => rank(a) - rank(b) || collator.compare(a.name, b.name));
}

/** The names directly under `dir` that hold, or are, something in `changed`. */
export function changedNames(dir: string, changed: ReadonlySet<string>): Set<string> {
  const prefix = dir === '/' ? '/' : `${dir}/`;
  const names = new Set<string>();
  for (const path of changed) {
    if (path.startsWith(prefix)) names.add(path.slice(prefix.length).split('/')[0]!);
  }
  return names;
}

export function FolderList({
  dir,
  entries,
  changed,
  live,
  top = 0,
  onTop,
  onOpen,
}: {
  dir: string;
  entries: readonly HostFilesEntry[];
  changed: ReadonlySet<string>;
  /** Absolute paths an agent is editing now. */
  live: ReadonlySet<string>;
  /** Where the list opens: how far it was scrolled. */
  top?: number;
  onTop?(top: number): void;
  onOpen(path: string, entry: HostFilesEntry): void;
}): React.ReactElement {
  const colors = useTheme();
  const sorted = React.useMemo(() => sortEntries(entries), [entries]);
  const marked = React.useMemo(() => changedNames(dir, changed), [dir, changed]);
  return (
    <FlatList
      testID="folder-list"
      data={sorted}
      keyExtractor={(e) => e.name}
      getItemLayout={(_, i) => ({ length: ROW_HEIGHT + 1, offset: (ROW_HEIGHT + 1) * i, index: i })}
      initialScrollIndex={Math.min(
        Math.floor(top / (ROW_HEIGHT + 1)),
        Math.max(0, sorted.length - 1),
      )}
      onScroll={onTop && ((e) => onTop(e.nativeEvent.contentOffset.y))}
      scrollEventThrottle={100}
      initialNumToRender={24}
      windowSize={9}
      contentContainerStyle={{ paddingBottom: space.xl }}
      renderItem={({ item, index }) => (
        <View
          style={{
            backgroundColor: colors.paperRaised,
            marginHorizontal: space.md,
            borderTopWidth: 1,
            borderTopColor: index === 0 ? colors.paperRaised : colors.lineSoft,
            ...(index === 0 && { borderTopLeftRadius: radii.lg, borderTopRightRadius: radii.lg }),
            ...(index === sorted.length - 1 && {
              borderBottomLeftRadius: radii.lg,
              borderBottomRightRadius: radii.lg,
            }),
          }}
        >
          <FileRow
            testID={`entry-${item.name}`}
            name={item.name}
            kind={item.type === 'dir' ? 'dir' : 'file'}
            detail={
              item.type === 'file' && item.size !== undefined ? formatSize(item.size) : undefined
            }
            changed={marked.has(item.name)}
            live={live.has(childPath(dir, item.name))}
            chevron={item.type === 'dir'}
            onPress={() => onOpen(childPath(dir, item.name), item)}
          />
        </View>
      )}
    />
  );
}
