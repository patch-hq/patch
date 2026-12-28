// The files opened last on a host, as a section (spec/15 § Files); nothing when there are none.

import { useNavStore } from '@patch/client';
import React from 'react';
import { FileRow } from './FileRow';
import { Section } from './Section';
import { baseName, folderOf } from '../../lib/filePaths';

const SHOWN = 5;

export function RecentFiles({
  hostId,
  home,
  onOpen,
}: {
  hostId: string;
  home: string | null;
  onOpen(path: string): void;
}): React.ReactElement | null {
  const recents = useNavStore((s) => s.recents[hostId]);
  if (!recents?.length) return null;
  return (
    <Section title="Recent">
      {recents.slice(0, SHOWN).map((path) => (
        <FileRow
          key={path}
          name={baseName(path)}
          detail={folderOf(path, home)}
          stacked
          onPress={() => onOpen(path)}
        />
      ))}
    </Section>
  );
}
