// Opening files from a chat (spec/15 § Files): which file a link, a tool call or a card names, and where in it.

import React from 'react';
import type { FileAt } from './filesRoutes';

/** The host the chat on screen runs on: the files its links and cards name are on it. */
export const ChatHostContext = React.createContext<string | null>(null);

const FILE_LINK = /^(?:file:\/\/)?(\/(?!\/)[^\s?#]*?)(?::(\d+)|#L(\d+))?$/;

/** The absolute file path a markdown link names, with its line (`/a/b.ts:12` or `#L12`); null for anything else. */
export function fileLinkTarget(href: string): { path: string; at: FileAt } | null {
  const m = FILE_LINK.exec(href);
  if (!m) return null;
  const line = m[2] ?? m[3];
  return { path: decodeURI(m[1]!), at: line === undefined ? {} : { line: Number(line) } };
}

/** The file an Edit, Write or MultiEdit call changed, with text to find the change by. */
export function editedFile(
  tool: string | undefined,
  args: unknown,
): { path: string; at: FileAt } | null {
  const a = (args ?? {}) as Record<string, unknown>;
  const path = a['file_path'];
  if (!tool || typeof path !== 'string' || !path.startsWith('/')) return null;
  const t = tool.toLowerCase();
  const first =
    t === 'edit'
      ? a['new_string']
      : t === 'multiedit'
        ? (a['edits'] as Array<Record<string, unknown>> | undefined)?.[0]?.['new_string']
        : t === 'write'
          ? ''
          : undefined;
  if (first === undefined) return null;
  const line =
    typeof first === 'string' ? first.split('\n').find((l) => l.trim() !== '') : undefined;
  return { path, at: line === undefined ? {} : { find: line } };
}
