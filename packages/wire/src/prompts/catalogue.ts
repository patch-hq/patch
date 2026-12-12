// A catalogue is a list of entries checked once: unique ids, and a default that its own slot rules
// accept. The real one is built in `index.ts`; tests build small ones.

import { promptTextProblems } from './render.js';
import type { PromptEntry } from './types.js';

export interface PromptCatalogue {
  readonly all: readonly PromptEntry[];
  /** The entry for `id`; throws for an unknown id, so a typo cannot read as "no prompt". */
  get(id: string): PromptEntry;
  has(id: string): boolean;
}

export function createCatalogue(entries: readonly PromptEntry[]): PromptCatalogue {
  const byId = new Map<string, PromptEntry>();
  for (const entry of entries) {
    if (byId.has(entry.id)) throw new Error(`prompt catalogue: ${entry.id} is declared twice`);
    const names = entry.slots.map((s) => s.name);
    if (new Set(names).size !== names.length) {
      throw new Error(`prompt catalogue: ${entry.id} declares a slot twice`);
    }
    const problems = promptTextProblems(entry, entry.default);
    if (problems.length > 0) {
      throw new Error(
        `prompt catalogue: the default of ${entry.id} is invalid: ${problems.join('; ')}`,
      );
    }
    byId.set(entry.id, entry);
  }
  return {
    all: entries,
    has: (id) => byId.has(id),
    get(id) {
      const entry = byId.get(id);
      if (entry === undefined) throw new Error(`prompt catalogue: no prompt called ${id}`);
      return entry;
    },
  };
}
