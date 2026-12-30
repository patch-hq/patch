import { describe, expect, it } from 'vitest';
import { PROVIDERS } from '../src/providers.js';
import { MeetingEngine } from '../src/audio.js';
import { pickerProviders } from '../src/providerPickers.js';

const ids = (o: { id: string }[]): string[] => o.map((x) => x.id);

describe('pickerProviders', () => {
  it('offers every registered chat provider, filtered by what it can run', () => {
    expect(ids(pickerProviders('chat'))).toEqual(PROVIDERS.map((p) => p.id));
    expect(ids(pickerProviders('chat', { permissionMode: 'auto' }))).toEqual(['claude']);
    expect(ids(pickerProviders('chat', { supportsEffort: false }))).toEqual(['codex', 'acp']);
  });

  it('filters dictation engines by device kind', () => {
    expect(ids(pickerProviders('dictation', { surfaceKind: 'mobile' }))).toContain('device');
    expect(ids(pickerProviders('dictation', { surfaceKind: 'web' }))).not.toContain('local');
    expect(ids(pickerProviders('dictation', { surfaceKind: 'desktop' }))).toContain('local');
    expect(ids(pickerProviders('dictation'))).toContain('groq');
  });

  it('offers every meeting engine with a label', () => {
    const o = pickerProviders('meeting');
    expect(ids(o)).toEqual([...MeetingEngine.options]);
    expect(o.every((x) => x.label.length > 0)).toBe(true);
  });

  it('splits direct-call engines by where they run', () => {
    expect(ids(pickerProviders('direct-stt', { where: 'cloud' }))).toEqual([
      'groq',
      'elevenlabs',
      'deepgram',
      'openai',
      'deepinfra',
    ]);
    expect(ids(pickerProviders('direct-tts', { where: 'device' }))).toEqual(['kokoro', 'android']);
  });
});
