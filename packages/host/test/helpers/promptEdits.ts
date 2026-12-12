// The host's global prompt store, with the user's edits set by a test. Always `resetPrompts()` after.

import { prompts } from '../../src/promptStore.js';

export function editPrompts(edits: Record<string, string>): void {
  prompts.attach({
    overrides: () =>
      Object.fromEntries(
        Object.entries(edits).map(([id, text]) => [id, { text, baseHash: 'test', editedAt: 0 }]),
      ),
    legacy: () => undefined,
  });
}

export function resetPrompts(): void {
  prompts.attach({ overrides: () => ({}), legacy: () => undefined });
}
