// The text of a catalogue prompt the server itself sends (the job autonomy line, the "ran late"
// lines): the user's edit from `promptOverrides` or the catalogue default, with its slots filled.
//
// NO FALLBACK: an edit that cannot be rendered throws a `PromptRenderError` naming the prompt,
// rather than quietly sending the default. Saves are validated, so this fires only for a file
// edited by hand.

import {
  PROMPT_CATALOGUE,
  promptTextProblems,
  PromptRenderError,
  renderPrompt,
  type PromptOverrides,
} from '@patch/wire';

/** Reads `promptOverrides` at the moment of the call, so an edit reaches the next send. */
export type PromptText = (id: string, values?: Readonly<Record<string, string>>) => string;

export function promptTextFrom(overrides: () => PromptOverrides): PromptText {
  return (id, values = {}) => {
    const entry = PROMPT_CATALOGUE.get(id);
    const edited = overrides()[id]?.text;
    if (edited === undefined) return renderPrompt(entry, values);
    const problems = promptTextProblems(entry, edited);
    if (problems.length > 0) {
      throw new PromptRenderError(id, null, `the edited text is not valid: ${problems.join('; ')}`);
    }
    return renderPrompt(entry, values, edited);
  };
}

/** Patch's own text, with no edits (a dispatcher built without a settings store). */
export const defaultPromptText: PromptText = promptTextFrom(() => ({}));
