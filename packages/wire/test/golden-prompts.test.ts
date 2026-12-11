import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LINK_SUMMARY_PROMPT,
  DEFAULT_MANAGER_PROMPT,
  DEFAULT_MANAGER_VOICE_PROMPT,
  DEFAULT_MEETING_ACTIONS_PROMPT,
  DEFAULT_MEETING_NOTES_PROMPT,
  DEFAULT_MEETING_NOW_PROMPT,
  DEFAULT_QUESTION_EXPIRED_PROMPT,
  DEFAULT_VOICE_DIRECT_CALL_REPLY,
  DEFAULT_VOICE_GUEST_PROMPT,
  DEFAULT_VOICE_INSTRUCTIONS,
  DEFAULT_VOICE_RELAY_CHAT_REPLY,
  DEFAULT_VOICE_RELAY_FAILURE,
  DEFAULT_VOICE_RELAY_HANDOFF_ANSWER,
  DEFAULT_VOICE_RELAY_UNPROMPTED,
  DEFAULT_WATCH_CHECK_IN_PROMPT,
} from '../src/index.js';
import { DEFAULT_JOB_AUTONOMY_PROMPT } from '../src/jobs.js';
import { goldenHash, goldenKeys, goldenManifest, goldenPrompt } from './golden/index.js';

describe('golden prompts', () => {
  it('records a hash that matches every file', () => {
    for (const [key, hash] of Object.entries(goldenManifest())) {
      expect(createHash('sha256').update(goldenPrompt(key)).digest('hex'), key).toBe(hash);
      expect(goldenHash(key), key).toBe(hash);
    }
  });

  it('covers each audit area', () => {
    const areas = new Set(goldenKeys().map((k) => k.split('.')[0]));
    for (const area of ['agent', 'goal', 'meeting', 'note', 'oneshot', 'tool', 'turn', 'voice']) {
      expect(areas.has(area), area).toBe(true);
    }
  });

  it('refuses an unknown key', () => {
    expect(() => goldenPrompt('no.such.prompt')).toThrow('no golden prompt called no.such.prompt');
  });

  // The defaults that already live in wire are checked here, so a part cannot change one without
  // regenerating the golden on purpose.
  it.each([
    ['agent.manager-prompt', DEFAULT_MANAGER_PROMPT],
    ['oneshot.link-summary.default', DEFAULT_LINK_SUMMARY_PROMPT],
    ['meeting.now', DEFAULT_MEETING_NOW_PROMPT],
    ['meeting.notes', DEFAULT_MEETING_NOTES_PROMPT],
    ['meeting.actions', DEFAULT_MEETING_ACTIONS_PROMPT],
    ['default.job-autonomy', DEFAULT_JOB_AUTONOMY_PROMPT],
    ['default.question-expired', DEFAULT_QUESTION_EXPIRED_PROMPT],
    ['default.watch-check-in', DEFAULT_WATCH_CHECK_IN_PROMPT],
    ['voice.instructions', DEFAULT_VOICE_INSTRUCTIONS],
    ['voice.guest', DEFAULT_VOICE_GUEST_PROMPT],
    ['voice.relay.handoff-answer', DEFAULT_VOICE_RELAY_HANDOFF_ANSWER],
    ['voice.relay.chat-reply', DEFAULT_VOICE_RELAY_CHAT_REPLY],
    ['voice.relay.unprompted', DEFAULT_VOICE_RELAY_UNPROMPTED],
    ['voice.relay.failure', DEFAULT_VOICE_RELAY_FAILURE],
    ['voice.direct-call-reply', DEFAULT_VOICE_DIRECT_CALL_REPLY],
    ['voice.manager.prompt', DEFAULT_MANAGER_VOICE_PROMPT],
  ])('%s matches the default in wire', (key, text) => {
    expect(text).toBe(goldenPrompt(key));
  });
});
