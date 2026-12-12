import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PromptRenderError, type PromptOverrides } from '@patch/wire';
import { defaultPromptText, promptTextFrom } from '../src/prompt-text.js';
import { serverGolden } from './golden/index.js';

// The host's goldens live with the wire package.
const wireGolden = (key: string): string =>
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../../wire/test/golden/prompts', `${key}.txt`),
    'utf8',
  );

describe('server-side catalogue prompts', () => {
  it('the job autonomy default is byte for byte the golden', () => {
    expect(defaultPromptText('job.autonomy')).toBe(wireGolden('job.autonomy'));
  });

  it('the "ran late" lines are byte for byte their goldens', () => {
    expect(defaultPromptText('job.ran-late-name', { name: 'Daily reset', due: '05:00 CEST' })).toBe(
      serverGolden('job.ran-late.name'),
    );
    const note = defaultPromptText('job.ran-late-note', { due: '05:00 CEST' });
    expect(serverGolden('job.ran-late.message').startsWith(`${note}\n\n`)).toBe(true);
  });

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
