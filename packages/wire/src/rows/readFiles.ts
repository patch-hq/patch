// The files a run of tool calls read, each with what its small preview shows (spec/14 § Tool calls).

import { folderName } from '../index.js';
import { asBlobRef, imageDataUri, resultBlocks, type ToolImageSource } from '../tool-result.js';
import type { Entry } from './entry.js';

type Call = Pick<Entry, 'tool' | 'toolArgs' | 'toolResult' | 'toolIsError'>;

export type ReadPreview =
  | { kind: 'reading' }
  | { kind: 'image'; image: ToolImageSource }
  | { kind: 'text'; text: string }
  /** Read, with nothing to draw but its icon. */
  | { kind: 'file' };

export interface ReadFile {
  path: string;
  name: string;
  preview: ReadPreview;
}

/** As much of a file as a preview can show. */
const PREVIEW_LINES = 12;

/** `Read` numbers every line it returns: `12→code`, or a tab in place of the arrow. */
const LINE_NUMBER = /^\s*\d+[→\t]/;

function textOf(result: unknown): string {
  if (typeof result === 'string') return result;
  const blob = asBlobRef(result);
  if (blob) return blob.preview;
  return resultBlocks(result)
    .map((b) => (b as { text?: unknown } | null)?.text)
    .filter((t) => typeof t === 'string')
    .join('\n');
}

function previewOf(path: string, result: unknown, chatId: string): ReadPreview {
  // A PDF comes back as a sentence about the file, not its contents.
  if (path.toLowerCase().endsWith('.pdf')) return { kind: 'file' };
  for (const block of resultBlocks(result)) {
    const image = imageDataUri(block, chatId);
    if (image) return { kind: 'image', image };
  }
  const text = textOf(result)
    .split('\n', PREVIEW_LINES)
    .map((line) => line.replace(LINE_NUMBER, ''))
    .join('\n');
  return text.trim() === '' ? { kind: 'file' } : { kind: 'text', text };
}

/**
 * One entry per file, in the order they were first read. A failed read has none, nor does one that
 * never returned; `isRunning` says which calls still may.
 */
export function readFiles<E extends Call>(
  calls: readonly { call: E; result?: E | undefined }[],
  chatId: string,
  isRunning: (call: E) => boolean,
): ReadFile[] {
  const files = new Map<string, ReadFile>();
  for (const { call, result } of calls) {
    if (call.tool !== 'Read' || result?.toolIsError) continue;
    if (!result && !isRunning(call)) continue;
    const path = (call.toolArgs as { file_path?: unknown } | undefined)?.file_path;
    if (typeof path !== 'string' || path === '') continue;
    const seen = files.get(path);
    if (seen && seen.preview.kind !== 'reading') continue;
    files.set(path, {
      path,
      name: folderName(path),
      preview: result ? previewOf(path, result.toolResult, chatId) : { kind: 'reading' },
    });
  }
  return [...files.values()];
}

/** The files a strip of `slots` tiles shows; when they do not all fit the last tile counts the rest. */
export function fitFiles(
  files: readonly ReadFile[],
  slots: number,
): { shown: readonly ReadFile[]; more: number } {
  if (files.length <= slots) return { shown: files, more: 0 };
  return { shown: files.slice(0, slots - 1), more: files.length - slots + 1 };
}
