import { describe, expect, it } from 'vitest';
import { accountDisplayLabel, chatAccountLabel, withDisplayLabels } from '../src/accountDisplay.js';

describe('account display labels', () => {
  it('shows the agreed names for the stored API-key defaults, and nothing else', () => {
    expect(accountDisplayLabel('Claude API (paid)')).toBe('Anthropic API key');
    expect(accountDisplayLabel('OpenAI API (paid)')).toBe('OpenAI API key');
    expect(accountDisplayLabel('Work Claude')).toBe('Work Claude');
  });

  it('renames labels in a secrets summary without touching ids or other fields', () => {
    const secrets = {
      claude: [
        { id: 'a', label: 'Claude API (paid)', connected: true },
        { id: 'b', label: 'me@example.com', connected: true },
      ],
      codex: [{ id: 'c', label: 'OpenAI API (paid)', kind: 'apiKey' }],
      providerKeys: { groq: true },
    };
    const shown = withDisplayLabels(secrets);
    expect(shown.claude.map((a) => [a.id, a.label])).toEqual([
      ['a', 'Anthropic API key'],
      ['b', 'me@example.com'],
    ]);
    expect(shown.codex[0]).toEqual({ id: 'c', label: 'OpenAI API key', kind: 'apiKey' });
    expect(shown.providerKeys).toEqual({ groq: true });
    expect(secrets.claude[0]!.label).toBe('Claude API (paid)');
  });
});

describe('chatAccountLabel', () => {
  it('names a locked account, and reads Auto with the account in use otherwise', () => {
    expect(chatAccountLabel('work', 'Default')).toBe('work');
    expect(chatAccountLabel(undefined, 'Default')).toBe('Auto (Default)');
    expect(chatAccountLabel(undefined, undefined)).toBe('Auto');
  });
});
