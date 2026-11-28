import { describe, expect, test } from 'vitest';
import { DEFAULT_VOICE_GUEST_PROMPT, voicePersonPrompt } from '../src/voice-profiles.js';

describe('voicePersonPrompt', () => {
  test('a custom prompt is used as written', () => {
    expect(
      voicePersonPrompt({ name: 'Eleanor', access: 'household', prompt: 'Talk simply.' }, 'G'),
    ).toBe('Talk simply.');
  });
  test('a blank prompt is the default for the access level', () => {
    expect(voicePersonPrompt({ name: 'Tom', access: 'owner', prompt: '' }, 'G')).toBe(
      'You are speaking with Tom.',
    );
    expect(
      voicePersonPrompt({ name: 'Ann', access: 'guest', prompt: '' }, DEFAULT_VOICE_GUEST_PROMPT),
    ).toBe(DEFAULT_VOICE_GUEST_PROMPT);
    expect(voicePersonPrompt({ name: 'Ann', access: 'guest', prompt: '' }, 'EDITED')).toBe(
      'EDITED',
    );
  });
});
