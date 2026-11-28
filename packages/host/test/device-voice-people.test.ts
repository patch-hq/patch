import { describe, expect, test } from 'vitest';
import type { VoiceProfile } from '@patch/wire';
import { appSpeakerInstruction, speakerInstruction } from '../src/audio/deviceVoice.js';

const p = (name: string, access: VoiceProfile['access'], prompt = ''): VoiceProfile => ({
  id: name,
  name,
  access,
  prompt,
  samples: 0,
});

describe('people prompts', () => {
  test('an app call is told the owner’s prompt; nothing when no owner is enrolled', () => {
    expect(appSpeakerInstruction([p('Ann', 'household'), p('Tom', 'owner', 'TOM')], 'G')).toBe(
      'TOM',
    );
    expect(appSpeakerInstruction([p('Ann', 'household')], 'G')).toBe('');
  });
  test('someone not recognised, and a guest without a prompt, get the guest prompt', () => {
    expect(speakerInstruction(null, 'GUEST')).toContain('GUEST');
    expect(speakerInstruction(p('Sam', 'guest'), 'GUEST')).toContain('GUEST');
    expect(speakerInstruction(p('Sam', 'guest', 'SAM'), 'GUEST')).not.toContain('GUEST');
  });
});
