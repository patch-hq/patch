// The Prompts page's logic apart from the screen: what text is in force for a prompt, how the
// catalogue is laid out in rows, which providers do not get a prompt, the word diff against the
// default, and the server's refusal of a save split out by prompt.

import {
  PROMPT_CATALOGUE,
  PROMPT_GROUPS,
  PROVIDERS,
  type PromptEntry,
  type PromptGroup,
  type PromptOverrides,
} from '@patch/wire';

/** The text in force for `entry`: the user's edit, else the default. */
export const promptText = (entry: PromptEntry, overrides: PromptOverrides): string =>
  overrides[entry.id]?.text ?? entry.default;

export const isEdited = (id: string, overrides: PromptOverrides): boolean =>
  overrides[id] !== undefined;

/** The text in force for a prompt id; throws for an id the catalogue lacks, so a stale link says so. */
export function promptTextById(id: string, overrides: PromptOverrides): string {
  return promptText(PROMPT_CATALOGUE.get(id), overrides);
}

/** A row on the page: one prompt, or one tool with its description and each parameter. */
export interface PromptRowModel {
  /** The anchor: the prompt's id, or the tool's description id for a tool row. */
  id: string;
  title: string;
  readBy: string;
  group: PromptGroup;
  /** The prompts the row edits, the main one first. A tool row also has its parameters. */
  entries: PromptEntry[];
}

const TOOL_ID = /^(tool|voice\.tool)\.([^.]+)(?:\..+)?$/;

/** The id of the tool a prompt belongs to (`tool.patch_peek.limit` → `tool.patch_peek`), or null. */
export function toolRowId(id: string): string | null {
  const m = TOOL_ID.exec(id);
  return m ? `${m[1]}.${m[2]}` : null;
}

/** The row an id is shown in: a tool's parameter lives in its tool's row. */
export const rowIdFor = (id: string): string => toolRowId(id) ?? id;

/** The catalogue as the page lays it out, in group order; a tool and its parameters are one row. */
export function promptRows(
  entries: readonly PromptEntry[] = PROMPT_CATALOGUE.all,
): PromptRowModel[] {
  const rows = new Map<string, PromptRowModel>();
  for (const entry of entries) {
    const tool = toolRowId(entry.id);
    const id = tool ?? entry.id;
    const row = rows.get(id);
    if (row) {
      row.entries.push(entry);
      continue;
    }
    rows.set(id, {
      id,
      title: entry.title,
      readBy: entry.readBy,
      group: entry.group,
      entries: [entry],
    });
  }
  return [...rows.values()];
}

export interface PromptGroupModel {
  group: PromptGroup;
  rows: PromptRowModel[];
}

export function promptGroups(rows: readonly PromptRowModel[]): PromptGroupModel[] {
  return PROMPT_GROUPS.map((group) => ({
    group,
    rows: rows.filter((r) => r.group === group),
  })).filter((g) => g.rows.length > 0);
}

export const rowEdited = (row: PromptRowModel, overrides: PromptOverrides): boolean =>
  row.entries.some((e) => isEdited(e.id, overrides));

/** Does the row match what was typed in the search box (title, where it is read, its text)? */
export function rowMatches(
  row: PromptRowModel,
  overrides: PromptOverrides,
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  return (
    row.title.toLowerCase().includes(q) ||
    row.readBy.toLowerCase().includes(q) ||
    row.entries.some((e) => promptText(e, overrides).toLowerCase().includes(q))
  );
}

/** The providers that do not get this prompt, by name: "ACP agent". Empty when every provider does. */
export function notSentTo(entry: PromptEntry): string[] {
  return PROVIDERS.filter((p) => !entry.sentTo.providers.includes(p.id)).map((p) => p.label);
}

/** sha256 of a prompt's text, as an override records the default it was made against. */
export async function hashText(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface DiffPart {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

/** A word diff of `from` against `to`: what was removed and what was added, with whitespace kept. */
export function wordDiff(from: string, to: string): DiffPart[] {
  const a = from.match(/\s+|[^\s]+/g) ?? [];
  const b = to.match(/\s+|[^\s]+/g) ?? [];
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i]![j] =
        a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const parts: DiffPart[] = [];
  const push = (kind: DiffPart['kind'], text: string): void => {
    const last = parts.at(-1);
    if (last?.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push('same', a[i]!);
      i += 1;
      j += 1;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      push('removed', a[i]!);
      i += 1;
    } else {
      push('added', b[j]!);
      j += 1;
    }
  }
  while (i < n) push('removed', a[i++]!);
  while (j < m) push('added', b[j++]!);
  return parts;
}

const REFUSAL = /^A prompt was not saved: /;

/**
 * The server's `invalid_prompt` sentence ("A prompt was not saved: <id>: <problem>; <id>: <problem>")
 * split into the problems of each prompt. Anything that is not that sentence, or names no prompt,
 * is returned under `rest` so it is shown, never dropped.
 */
export function problemsByPrompt(message: string): { byId: Map<string, string[]>; rest: string[] } {
  const byId = new Map<string, string[]>();
  const rest: string[] = [];
  const body = message.replace(REFUSAL, '');
  for (const piece of body.split('; ')) {
    const at = piece.indexOf(': ');
    const id = at > 0 ? piece.slice(0, at) : '';
    if (id !== '' && PROMPT_CATALOGUE.has(id)) {
      byId.set(id, [...(byId.get(id) ?? []), piece.slice(at + 2)]);
    } else if (piece !== '') rest.push(piece);
  }
  return { byId, rest };
}

/**
 * The prompt a note appears under, by the label its row shows (`Goal set`, `Finished · <chat>`).
 * Several entries can share a label; the first stands for them. Null for a label no entry declares.
 */
export function promptForNoteLabel(label: string): PromptEntry | null {
  return (
    PROMPT_CATALOGUE.all.find((e) => {
      const n = e.noteLabel;
      if (n === undefined) return false;
      return n.prefix === true ? label.startsWith(n.text) : label === n.text;
    }) ?? null
  );
}
