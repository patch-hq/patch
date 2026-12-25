import { describe, expect, it } from 'vitest';
import { PromptRenderError, type PromptOverrides } from '@patch/wire';
import { promptTextFrom } from '../src/prompt-text.js';

describe('server-side catalogue prompts', () => {
  it('applies an edit at the moment of the call, with its slots filled', () => {
    let overrides: PromptOverrides = {};
    const text = promptTextFrom(() => overrides);
    expect(text('job.ran-late-note', { due: '03:00' })).toBe(
      '[Ran late (due 03:00): its host was offline.]',
    );
    overrides = {
      'job.ran-late-note': { text: 'Late, was due {due}.', baseHash: 'h', editedAt: 1 },
    };
    expect(text('job.ran-late-note', { due: '03:00' })).toBe('Late, was due 03:00.');
  });

  it('stops with the prompt named when an edit cannot be rendered, rather than sending the default', () => {
    const bad = promptTextFrom(() => ({
      'job.ran-late-note': { text: 'Late, was due {when}.', baseHash: 'h', editedAt: 1 },
    }));
    expect(() => bad('job.ran-late-note', { due: '03:00' })).toThrow(PromptRenderError);
    expect(() => bad('job.ran-late-note', { due: '03:00' })).toThrow(/job\.ran-late-note/);
  });
});
