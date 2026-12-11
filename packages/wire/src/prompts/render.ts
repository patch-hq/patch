// Filling a prompt's slots, and checking a text before it is saved (BUILD-PLAN § 1).
//
// Only the entry's declared slot names are substituted. Any other brace stays literal: the meeting
// and hook prompts carry JSON examples. A missing value throws, naming the prompt and the slot:
// there is no fallback to the default, so a broken override stops the run with a reason.

import type { PromptEntry } from './types.js';

/** A prompt that cannot be rendered. `promptId` and `slot` say which. */
export class PromptRenderError extends Error {
  constructor(
    readonly promptId: string,
    readonly slot: string | null,
    message: string,
  ) {
    super(`prompt ${promptId}: ${message}`);
    this.name = 'PromptRenderError';
  }
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const slotPattern = (entry: PromptEntry): RegExp | null =>
  entry.slots.length === 0
    ? null
    : new RegExp(`\\{(${entry.slots.map((s) => escapeRegExp(s.name)).join('|')})\\}`, 'g');

/**
 * The text with each declared slot replaced by its value, in one pass (a value that itself
 * contains `{name}` is left alone). `text` is the text in force: the entry's default unless the
 * caller passes the user's override.
 */
export function renderPrompt(
  entry: PromptEntry,
  values: Readonly<Record<string, string>>,
  text: string = entry.default,
): string {
  const declared = new Set(entry.slots.map((s) => s.name));
  for (const name of Object.keys(values)) {
    if (!declared.has(name)) {
      throw new PromptRenderError(entry.id, name, `has no slot called {${name}}`);
    }
  }
  const pattern = slotPattern(entry);
  for (const slot of entry.slots) {
    if (slot.required && !text.includes(`{${slot.name}}`)) {
      throw new PromptRenderError(
        entry.id,
        slot.name,
        `the text no longer contains {${slot.name}}`,
      );
    }
  }
  if (pattern === null) return text;
  return text.replace(pattern, (_match, name: string) => {
    const value = values[name];
    if (value === undefined) {
      throw new PromptRenderError(entry.id, name, `no value was given for {${name}}`);
    }
    return value;
  });
}

/** An identifier-shaped `{token}`: a likely typo of a slot name. JSON braces never look like this. */
const TOKEN = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/**
 * Why `text` may not be saved as this prompt, one reason per problem; empty when it may. Checked
 * on the server at save: an unknown `{token}` is refused rather than left as silent literal text.
 */
export function promptTextProblems(entry: PromptEntry, text: string): string[] {
  const problems: string[] = [];
  if (text.trim() === '' && entry.allowEmpty !== true) {
    problems.push('the text cannot be empty');
  }
  for (const slot of entry.slots) {
    if (slot.required && !text.includes(`{${slot.name}}`)) {
      problems.push(`it must keep {${slot.name}}`);
    }
  }
  const declared = new Set(entry.slots.map((s) => s.name));
  const unknown = new Set<string>();
  for (const match of text.matchAll(TOKEN)) {
    if (!declared.has(match[1]!)) unknown.add(match[1]!);
  }
  for (const token of unknown) problems.push(`{${token}} is not a slot of this prompt`);
  return problems;
}
