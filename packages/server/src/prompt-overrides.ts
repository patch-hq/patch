// The server's half of the prompt catalogue (BUILD-PLAN § 1, "Editing, storing, applying"). Pure functions over `promptOverrides`; `SharedSettingsService` owns the state.
//
//   validate  a save is refused, with the prompt named, when its text breaks the entry's slot
//             rules or names a prompt the catalogue does not have. Nothing is dropped quietly.
//   merge     a patch is merged into the overrides by id.

import {
  promptTextProblems,
  type PromptCatalogue,
  type PromptOverrides,
  type PromptOverridesPatch,
} from '@patch/wire';

/** The text a prompt has with no edit: the catalogue's default. */
const defaultTextFor = (id: string, catalogue: PromptCatalogue): string | undefined =>
  catalogue.has(id) ? catalogue.get(id).default : undefined;

/** Why a save is refused: one line per problem, each naming its prompt. */
export function promptOverrideProblems(
  patch: PromptOverridesPatch,
  catalogue: PromptCatalogue,
): string[] {
  const problems: string[] = [];
  for (const [id, override] of Object.entries(patch)) {
    if (override === null) continue;
    if (!catalogue.has(id)) {
      problems.push(`${id}: there is no prompt with that id`);
      continue;
    }
    for (const problem of promptTextProblems(catalogue.get(id), override.text)) {
      problems.push(`${id}: ${problem}`);
    }
  }
  return problems;
}

/**
 * `overrides` with `patch` merged in by id (`null` deletes). Text equal to the default deletes the
 * override, so an edit never freezes an old default.
 */
export function mergePromptOverrides(
  overrides: PromptOverrides,
  patch: PromptOverridesPatch,
  catalogue: PromptCatalogue,
): PromptOverrides {
  const merged = { ...overrides };
  for (const [id, override] of Object.entries(patch)) {
    if (override === null || override.text === defaultTextFor(id, catalogue)) delete merged[id];
    else merged[id] = override;
  }
  return merged;
}
