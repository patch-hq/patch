// What the user changed that the agent has not seen (spec/02 § Notes to the
// agent). A save through the file service to a file inside a chat's folder is
// owed to that chat's next turn as a diff, keyed by path and independent of
// which surface or tab saved it.

import { relative, resolve } from 'node:path';
import { escapesFolder } from '../pathEscape.js';
import { noteFor } from '../notes.js';

/** A changed region longer than this is named, not shown: the note rides in the agent's prompt. */
export const MAX_DIFF_CHARS = 64 * 1024;

/** A file bigger than this is owed as "changed" without its text kept: the note could not show it anyway. */
const MAX_KEPT_CHARS = 1024 * 1024;

interface Owed {
  /** The file before the first save of this batch; null once it is too big to keep. */
  before: string | null;
  after: string | null;
}

export interface UserEditsOptions {
  /** Every chat's id and folder. */
  chats: () => Iterable<{ chatId: string; folder: string }>;
}

/** A unified diff of just the lines that differ, with their real line numbers. */
export function changedRegionDiff(path: string, before: string, after: string): string {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const removed = a.slice(start, endA);
  const added = b.slice(start, endB);
  const shown = [...removed, ...added].join('\n');
  const header = `--- a/${path}\n+++ b/${path}\n@@ -${start + 1},${removed.length} +${start + 1},${added.length} @@\n`;
  if (shown.length > MAX_DIFF_CHARS) {
    return `${header}(${removed.length} lines replaced by ${added.length}; too long to show here — read the file)\n`;
  }
  return header + removed.map((l) => `-${l}\n`).join('') + added.map((l) => `+${l}\n`).join('');
}

/** The note that tells the agent the user edited a file: the diff of what changed. */
export function documentEditedNote(path: string, diff: string): string {
  return noteFor('note.document-edited', { path, diff });
}

export class UserEdits {
  /** chatId → path → what is owed. */
  private readonly owed = new Map<string, Map<string, Owed>>();

  constructor(private readonly opts: UserEditsOptions) {}

  /** The user saved `path`, replacing `before` with `after`. */
  noteSaved(path: string, before: string, after: string): void {
    for (const { chatId, folder } of this.opts.chats()) {
      if (escapesFolder(relative(resolve(folder), path))) continue;
      let files = this.owed.get(chatId);
      if (!files) this.owed.set(chatId, (files = new Map()));
      const kept = before.length <= MAX_KEPT_CHARS && after.length <= MAX_KEPT_CHARS;
      const first = files.get(path);
      files.set(
        path,
        !kept || first?.before === null
          ? { before: null, after: null }
          : { before: first?.before ?? before, after },
      );
    }
  }

  /** Pull (and clear) what the chat's next turn is owed, one note per file that ended up different. */
  consume(chatId: string, folder: string | undefined): string {
    const files = this.owed.get(chatId);
    if (!files) return '';
    this.owed.delete(chatId);
    let out = '';
    for (const [path, { before, after }] of files) {
      if (before !== null && before === after) continue;
      const shown = folder === undefined ? path : relative(resolve(folder), path);
      const diff =
        before === null || after === null
          ? `(${shown} is too large to show a diff of — read the file)\n`
          : changedRegionDiff(shown, before, after);
      out += documentEditedNote(shown, diff);
    }
    return out;
  }
}
