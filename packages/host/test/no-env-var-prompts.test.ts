// Patch never asks a person to set an environment variable (spec/02 § Provider
// keys): every key and setting is given inside the app. Any message that reaches
// a user, or an agent relaying one, names the Settings page instead.

import { describe, expect, test } from 'vitest';
import { engineSetupLine, keyMissingGap, refusalMessage } from '@patch/wire/audio';

const ENV_NAME = /\b[A-Z][A-Z0-9]*_(?:API_)?(?:KEY|TOKEN)\b|\.env\b|env var/i;

describe('no env-var prompts', () => {
  test('the missing-key sentences name Settings → Connected services, never an env var', () => {
    const gap = (
      feature: Parameters<typeof keyMissingGap>[0],
      p: 'deepgram' | 'gemini' | 'openai',
    ) => refusalMessage(keyMissingGap(feature, p));
    const messages = [
      gap({ feature: 'dictation', engine: 'deepgram' }, 'deepgram'),
      gap({ feature: 'call', surface: 'call' }, 'gemini'),
      gap({ feature: 'call', surface: 'hands-free' }, 'openai'),
      ...(['gemini', 'openai', 'deepgram'] as const).map(
        (b) =>
          engineSetupLine(
            { kind: 'key', provider: b, role: 'agent' },
            {
              gemini: false,
              openai: false,
              groq: false,
              deepgram: false,
            },
          ) ?? '',
      ),
    ];
    for (const m of messages) {
      expect(m).not.toMatch(ENV_NAME);
      expect(m.length).toBeGreaterThan(0);
    }
    expect(messages[0]).toContain('Settings → Connected services');
  });
});
