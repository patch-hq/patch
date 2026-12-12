// The host's view of the prompt catalogue (BUILD-PLAN part 3A). Every call site that sends Patch
// text to a model asks the store for it: the store returns the user's edit when there is one and the
// catalogue's default when there is not, and renders the entry's slots.
//
// There is no fallback to the default. An edit that cannot be rendered (a slot it needs is gone, a
// `{token}` that is not a slot, empty text where that is not allowed) stops the run with a
// `PromptRenderError` naming the prompt.
//
// Until the server migrates the old settings (part 2), an edit may still live in its legacy field.
// The store reads both: `promptOverrides` first, then the legacy field named by LEGACY_PROMPT_FIELDS.
// That is two stores during a transition, not a fallback: a value in either is an edit.

import {
  LEGACY_PROMPT_FIELDS,
  PROMPT_CATALOGUE,
  PromptRenderError,
  promptTextProblems,
  renderPrompt,
  type PromptCatalogue,
  type PromptEntry,
  type PromptOverrides,
  type SharedSettings,
} from '@patch/wire';
import type { HostSettings } from './hostSettings.js';

/** Where the store reads the user's edits from. */
export interface PromptSource {
  overrides(): PromptOverrides;
  /** The value of a pre-catalogue setting, or undefined when this host does not hold it. */
  legacy(field: keyof SharedSettings): unknown;
}

const NO_EDITS: PromptSource = { overrides: () => ({}), legacy: () => undefined };

export class PromptStore {
  constructor(
    private source: PromptSource = NO_EDITS,
    private readonly catalogue: PromptCatalogue = PROMPT_CATALOGUE,
  ) {}

  /** Read edits from `source` from now on (the host does this once, with its live settings). */
  attach(source: PromptSource): void {
    this.source = source;
  }

  entry(id: string): PromptEntry {
    return this.catalogue.get(id);
  }

  /** The text in force for `id`: the user's edit or the default. Throws for an edit that is not valid. */
  text(id: string): string {
    const entry = this.catalogue.get(id);
    const edited = this.edit(entry);
    if (edited === undefined) return entry.default;
    const problems = promptTextProblems(entry, edited);
    if (problems.length > 0) {
      throw new PromptRenderError(id, null, `the edited text is not valid: ${problems.join('; ')}`);
    }
    return edited;
  }

  /** Whether the catalogue has a prompt called `id`. */
  has(id: string): boolean {
    return this.catalogue.has(id);
  }

  /**
   * The user's edit of `id`, validated, or undefined when it is unedited. For text whose default
   * lives in code (a tool's description): the code supplies the default, the store only the edit.
   */
  editedText(id: string): string | undefined {
    return this.edited(id) ? this.text(id) : undefined;
  }

  /**
   * Every edit of a prompt whose id starts with one of `prefixes`, by id. Each is validated, so a
   * bad edit throws a `PromptRenderError` naming the prompt rather than reaching the model.
   */
  editsWithPrefix(...prefixes: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const entry of this.catalogue.all) {
      if (!prefixes.some((p) => entry.id.startsWith(p))) continue;
      const text = this.editedText(entry.id);
      if (text !== undefined) out[entry.id] = text;
    }
    return out;
  }

  /** Whether the user has edited `id` (in either store). */
  edited(id: string): boolean {
    return this.edit(this.catalogue.get(id)) !== undefined;
  }

  /** The prompt with its slots filled in. */
  render(id: string, values: Readonly<Record<string, string>> = {}): string {
    return renderPrompt(this.catalogue.get(id), values, this.text(id));
  }

  /** The user's text for `entry` from either store, or undefined when it is unedited. */
  private edit(entry: PromptEntry): string | undefined {
    const override = this.source.overrides()[entry.id];
    if (override !== undefined) return override.text;
    const legacy = LEGACY_PROMPT_FIELDS.find((f) =>
      f.kind === 'record' ? entry.id.startsWith(f.idPrefix) : f.id === entry.id,
    );
    if (legacy === undefined) return undefined;
    const value = this.source.legacy(legacy.field);
    if (legacy.kind === 'record') {
      if (typeof value !== 'object' || value === null) return undefined;
      const text = (value as Record<string, unknown>)[entry.id.slice(legacy.idPrefix.length)];
      return typeof text === 'string' ? text : undefined;
    }
    if (typeof value !== 'string') return undefined;
    if (legacy.kind === 'text' && value === legacy.defaultText) return undefined;
    return value;
  }
}

/** The store the host's builders use. `attach` gives it the live settings at start-up. */
export const prompts = new PromptStore();

/** The live host settings as a source of edits, new and legacy. */
export function hostPromptSource(
  settings: Pick<
    HostSettings,
    | 'promptOverrides'
    | 'toolPromptOverrides'
    | 'managerPrompt'
    | 'managerVoicePrompt'
    | 'voiceInstructions'
    | 'voiceGuestPrompt'
    | 'voiceDirectCallReply'
    | 'voiceRelay'
    | 'goalGuidance'
    | 'meetingPrompts'
    | 'watchCheckInPrompt'
    | 'questionExpiredPrompt'
    | 'harnessSystemPrompt'
    | 'harnessToolsPrompt'
  >,
): PromptSource {
  return {
    overrides: () => settings.promptOverrides,
    legacy(field) {
      switch (field) {
        case 'voiceRelayHandoffAnswer':
          return settings.voiceRelay.handoffAnswer;
        case 'voiceRelayChatReply':
          return settings.voiceRelay.chatReply;
        case 'voiceRelayUnprompted':
          return settings.voiceRelay.unprompted;
        case 'voiceRelayFailure':
          return settings.voiceRelay.failure;
        case 'meetingNowPrompt':
          return settings.meetingPrompts.now;
        case 'meetingNotesPrompt':
          return settings.meetingPrompts.notes;
        case 'meetingActionsPrompt':
          return settings.meetingPrompts.actions;
        case 'harnessToolsPrompt':
          // undefined: the default; '': turned off; any other text: an edit.
          return settings.harnessToolsPrompt ?? null;
        default:
          return (settings as unknown as Record<string, unknown>)[field];
      }
    },
  };
}
