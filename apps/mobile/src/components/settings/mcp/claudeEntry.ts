import type { ClaudeMcpEntry } from '@patch/wire';
import { commandLine } from '../../../lib/mcpServers';

/** Where one of Claude Code's servers is reached, as one line. */
export function claudeTarget(e: Pick<ClaudeMcpEntry, 'server'>): string {
  const s = e.server;
  if (s === undefined) return '';
  return 'url' in s ? s.url : commandLine(s);
}
