// The prompt catalogue's types (BUILD-PLAN § 1). Every piece of text Patch writes for a model is a
// `PromptEntry`: a stable id, where it is read, its default text, the slots the code fills in when
// it is sent, and which providers get it. A user's edit is one `PromptOverride` per id in the
// shared settings; absent means the default, so a better default reaches everyone who has not
// edited it.

import { z } from 'zod';
import type { ProviderId } from '../providers.js';

/** The headings of the Prompts page, in order. */
export const PROMPT_GROUPS = [
  'Goal judge',
  'Notes added to a chat',
  'Chat agent',
  'Voice',
  'Background jobs',
  'Meetings',
  'Patch tools',
] as const;
export type PromptGroup = (typeof PROMPT_GROUPS)[number];

/** A named hole in a prompt's text, written `{name}`. Names may contain spaces (`{history file}`). */
export interface PromptSlot {
  name: string;
  /** What the code puts there, in words the Prompts page can show. */
  meaning: string;
  /** The text must contain it: an edit that removes it is refused. */
  required: boolean;
}

/** Who gets a prompt: some providers, and a condition that decides whether they do. */
export interface PromptSentTo {
  providers: readonly ProviderId[];
  /** In words, when the code leaves it out ("Only at full strictness"). */
  condition?: string;
}

/** How a note appears in a chat: the `[Note: label]` that opens it. A prefix matches `Finished · <chat>`. */
export interface PromptNoteLabel {
  text: string;
  prefix?: boolean;
}

export interface PromptEntry {
  /** Stable, never renamed: `goal.judge.core`, `note.goal-set`, `tool.patch_notify`. */
  id: string;
  group: PromptGroup;
  title: string;
  /** "Read by the goal judge each time a chat with a goal stops". */
  readBy: string;
  /** The text, byte for byte what the code builds today. */
  default: string;
  slots: readonly PromptSlot[];
  sentTo: PromptSentTo;
  /** Saving empty text is meaningful (it turns the prompt off). */
  allowEmpty?: boolean;
  /** For a note: the label it appears under in a chat. */
  noteLabel?: PromptNoteLabel;
  /** Everything in the catalogue is Patch's; other owners' text is listed in the context view, not here. */
  owner: 'patch';
}

/** The user's edit of one prompt. */
export const PromptOverride = z
  .object({
    text: z.string(),
    /** Hash of the default when the edit was saved: the row says "default has changed since" when it differs. */
    baseHash: z.string().min(1),
    editedAt: z.number().int().nonnegative(),
  })
  .strict();
export type PromptOverride = z.infer<typeof PromptOverride>;

/** The stored edits, by prompt id. */
export const PromptOverrides = z.record(z.string().min(1), PromptOverride);
export type PromptOverrides = z.infer<typeof PromptOverrides>;

/** A write to the stored edits: a merge by id, `null` deletes. Never a whole-record replace. */
export const PromptOverridesPatch = z.record(z.string().min(1), PromptOverride.nullable());
export type PromptOverridesPatch = z.infer<typeof PromptOverridesPatch>;
