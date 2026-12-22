// One of Claude Code's MCP servers on one host, to edit or remove (Settings → Tools).

import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import type { ClaudeMcpEntry } from '@patch/wire';
import { ClaudeMcpEditor } from '../../src/components/settings/mcp/ClaudeMcpEditor';

export default function ClaudeMcpServerScreen(): React.ReactElement {
  const p = useLocalSearchParams<{
    hostId: string;
    name: string;
    file: ClaudeMcpEntry['origin']['file'];
    folder?: string;
  }>();
  return (
    <ClaudeMcpEditor
      hostId={p.hostId}
      name={p.name}
      file={p.file}
      {...(p.folder ? { folder: p.folder } : {})}
    />
  );
}
