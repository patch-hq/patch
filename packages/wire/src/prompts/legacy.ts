// The settings that held a prompt before the catalogue (BUILD-PLAN § 1, "The migration"), and the
// catalogue id each maps to. The server reads this table to turn each field that differs from its
// default into an override, to derive the field back from the overrides for older hosts, and to
// write a legacy write from an older surface through to `promptOverrides`. It goes when the
// minimum protocol next rises.

import type { SharedSettings } from '../events.js';
import { DEFAULT_JOB_AUTONOMY_PROMPT } from '../job-autonomy-prompt.js';
import { DEFAULT_LINK_SUMMARY_PROMPT } from '../link-summary-prompt.js';
import { DEFAULT_MANAGER_PROMPT } from '../manager-prompt.js';
import { DEFAULT_MANAGER_VOICE_PROMPT } from '../manager-voice-prompt.js';
import {
  DEFAULT_MEETING_ACTIONS_PROMPT,
  DEFAULT_MEETING_NOTES_PROMPT,
  DEFAULT_MEETING_NOW_PROMPT,
} from '../meeting-prompts.js';
import { DEFAULT_QUESTION_EXPIRED_PROMPT } from '../question-expired-prompt.js';
import { DEFAULT_VOICE_INSTRUCTIONS } from '../voice-instructions.js';
import { DEFAULT_VOICE_GUEST_PROMPT } from '../voice-profiles.js';
import {
  DEFAULT_VOICE_DIRECT_CALL_REPLY,
  DEFAULT_VOICE_RELAY_CHAT_REPLY,
  DEFAULT_VOICE_RELAY_FAILURE,
  DEFAULT_VOICE_RELAY_HANDOFF_ANSWER,
  DEFAULT_VOICE_RELAY_UNPROMPTED,
} from '../voice-relay.js';
import { DEFAULT_WATCH_CHECK_IN_PROMPT } from '../watch-check-in-prompt.js';

/**
 * - `text`: the field holds the prompt's text; unedited it holds `defaultText`. An empty
 *   `defaultText` is a prompt that is off or adds nothing until written (`goalGuidance`).
 * - `nullable`: `null` is the built-in default, `''` is the prompt turned off, any other text is
 *   an edit (`harnessToolsPrompt`). The prompt's entry has `allowEmpty`.
 * - `record`: one text per key, each key a prompt id after `idPrefix` (`toolPromptOverrides`).
 */
export type LegacyPromptField =
  | { kind: 'text'; field: keyof SharedSettings; id: string; defaultText: string }
  | { kind: 'nullable'; field: keyof SharedSettings; id: string }
  | { kind: 'record'; field: keyof SharedSettings; idPrefix: string };

const text = (field: keyof SharedSettings, id: string, defaultText: string): LegacyPromptField => ({
  kind: 'text',
  field,
  id,
  defaultText,
});

export const LEGACY_PROMPT_FIELDS: readonly LegacyPromptField[] = [
  text('managerPrompt', 'agent.manager-prompt', DEFAULT_MANAGER_PROMPT),
  text('managerVoicePrompt', 'voice.manager.prompt', DEFAULT_MANAGER_VOICE_PROMPT),
  text('voiceInstructions', 'voice.instructions', DEFAULT_VOICE_INSTRUCTIONS),
  text('voiceGuestPrompt', 'voice.guest', DEFAULT_VOICE_GUEST_PROMPT),
  text('voiceRelayHandoffAnswer', 'voice.relay.handoff-answer', DEFAULT_VOICE_RELAY_HANDOFF_ANSWER),
  text('voiceRelayChatReply', 'voice.relay.chat-reply', DEFAULT_VOICE_RELAY_CHAT_REPLY),
  text('voiceRelayUnprompted', 'voice.relay.unprompted', DEFAULT_VOICE_RELAY_UNPROMPTED),
  text('voiceRelayFailure', 'voice.relay.failure', DEFAULT_VOICE_RELAY_FAILURE),
  text('voiceDirectCallReply', 'voice.direct-call-reply', DEFAULT_VOICE_DIRECT_CALL_REPLY),
  text('goalGuidance', 'goal.judge.guidance', ''),
  text('linkSummaryPrompt', 'oneshot.link-summary.instruction', DEFAULT_LINK_SUMMARY_PROMPT),
  text('meetingNowPrompt', 'meeting.now', DEFAULT_MEETING_NOW_PROMPT),
  text('meetingNotesPrompt', 'meeting.notes', DEFAULT_MEETING_NOTES_PROMPT),
  text('meetingActionsPrompt', 'meeting.actions', DEFAULT_MEETING_ACTIONS_PROMPT),
  text('watchCheckInPrompt', 'agent.watch-check-in', DEFAULT_WATCH_CHECK_IN_PROMPT),
  text('questionExpiredPrompt', 'agent.question-expired', DEFAULT_QUESTION_EXPIRED_PROMPT),
  text('jobAutonomyPrompt', 'job.autonomy', DEFAULT_JOB_AUTONOMY_PROMPT),
  text('harnessSystemPrompt', 'agent.system-prompt', ''),
  { kind: 'nullable', field: 'harnessToolsPrompt', id: 'agent.tools-guidance' },
  { kind: 'record', field: 'toolPromptOverrides', idPrefix: 'tool.' },
];

/** The legacy field that holds prompt `id`, or undefined when `id` never had one. */
export function legacyFieldForPrompt(id: string): LegacyPromptField | undefined {
  return LEGACY_PROMPT_FIELDS.find((f) =>
    f.kind === 'record' ? id.startsWith(f.idPrefix) : f.id === id,
  );
}
