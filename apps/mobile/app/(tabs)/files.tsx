// Files tab (spec/15 § Files): the files workspace. Its first tab is the folder trail; a file opened from it is
// a tab beside it and fills the screen.

import { useNavStore } from '@patch/client';
import React from 'react';
import { FilesPane } from '../../src/components/files/FilesPane';
import { WorkspaceHost } from '../../src/components/workspace/WorkspaceHost';
import { baseName } from '../../src/lib/filePaths';
import { FILES } from '../../src/lib/workspace';

export default function FilesTab(): React.ReactElement {
  const open = useNavStore((s) => s.trail.at(-1)?.path);
  return (
    <WorkspaceHost
      subject={FILES}
      label={open === undefined ? 'Files' : baseName(open)}
      first={<FilesPane />}
    />
  );
}
