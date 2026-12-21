// Content search: `rg` over a root, its hits streamed as they are found.

import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { HostSearchMatch } from '@patch/wire';
import { RG_COMMON_ARGS, rgPath } from './rg.js';

/** A search that found this many matches stops early and reports `truncated`. */
export const HOST_SEARCH_MAX_MATCHES = 500;

/** A preview line longer than this is cut — the results list is one line each. */
const MAX_PREVIEW_LEN = 300;

// `--null` ends the path with a NUL, so a path containing `:` parses.
const LINE = /^([^\0]+)\0(\d+):(\d+):(.*)$/s;

function parse(line: string): HostSearchMatch | null {
  const m = LINE.exec(line);
  if (!m) return null;
  const preview = m[4]!;
  return {
    path: m[1]!,
    line: Number(m[2]),
    column: Number(m[3]),
    preview: preview.length > MAX_PREVIEW_LEN ? `${preview.slice(0, MAX_PREVIEW_LEN)}…` : preview,
  };
}

export interface ContentRun {
  /** Stops the search; no more batches follow. */
  kill: () => void;
  /** Resolves when `rg` has finished (or been killed). Rejects when it failed. */
  done: Promise<void>;
}

export function searchContent(
  root: string,
  query: string,
  caseSensitive: boolean,
  onBatch: (batch: HostSearchMatch[]) => void,
): ContentRun {
  const args = ['--line-number', '--column', '--null', '--no-heading', '--color=never', '-F'];
  if (!caseSensitive) args.push('-i');
  args.push(...RG_COMMON_ARGS, '--', query, '.');
  const child = spawn(rgPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] });
  const decoder = new StringDecoder('utf8');
  let pending = '';
  const emit = (lines: string[]): void => {
    const batch = lines.flatMap((l) => parse(l.startsWith('./') ? l.slice(2) : l) ?? []);
    if (batch.length > 0) onBatch(batch);
  };
  child.stdout.on('data', (buf: Buffer) => {
    const lines = (pending + decoder.write(buf)).split('\n');
    pending = lines.pop() ?? '';
    emit(lines);
  });
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => {
      emit([pending + decoder.end()].filter(Boolean));
      // 0 is matches found, 1 none, 2 some directories unreadable (the rest still searched).
      if (signal === null && code !== null && code > 2) reject(new Error(`rg exited ${code}`));
      else resolve();
    });
  });
  return { kill: () => child.kill(), done };
}
