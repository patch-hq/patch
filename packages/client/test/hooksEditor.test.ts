// lib/hooksEditor.ts — what a hook form may be saved as.

import { describe, it, expect } from 'vitest';
import type { Hook } from '@patch/wire/hooks';
import {
  blankHookDraft,
  canSave,
  draftFromHook,
  draftToBody,
  toggleIn,
} from '../src/lib/hooksEditor.js';

const script = (timeoutMs: string) => ({
  ...blankHookDraft(),
  name: 'tone',
  kind: 'script' as const,
  command: 'check.sh',
  timeoutMs,
});

describe('hook timeout', () => {
  it.each([[''], ['   '], ['30000'], [' 500 ']])('%j can be saved', (t) => {
    expect(canSave(script(t))).toBe(true);
  });

  it.each([['30s'], ['0'], ['-5'], ['1.5'], ['1e3'], ['abc']])(
    '%j cannot be saved — it would go out as null or a non-timeout',
    (t) => {
      expect(canSave(script(t))).toBe(false);
    },
  );

  it('is sent as a number, trimmed, or left out when blank', () => {
    expect(draftToBody(script(' 500 ')).timeoutMs).toBe(500);
    expect(draftToBody(script('  ')).timeoutMs).toBeUndefined();
  });
});

const scriptHook = {
  id: 'h1',
  name: 'Tone',
  enabled: true,
  when: 'user_message',
  kind: 'script',
  script: { command: 'check.sh' },
  gate: { hosts: ['home'], folders: ['/work'], chatIds: null, specialThreads: false, filter: null },
  timeoutMs: 15000,
} as unknown as Hook;
const promptHook = {
  ...scriptHook,
  id: 'h2',
  name: 'Polite',
  enabled: false,
  kind: 'prompt',
  script: undefined,
  prompt: { instructions: 'be nice', model: 'm1' },
  gate: {},
} as unknown as Hook;

describe('hooksEditor', () => {
  it('round-trips a hook through a draft', () => {
    const body = draftToBody(draftFromHook(promptHook));
    expect(body).toMatchObject({
      kind: 'prompt',
      prompt: { instructions: 'be nice', model: 'm1' },
    });
    expect(draftFromHook(scriptHook).hosts).toEqual(['home']);
  });
  it('blank drafts cannot be saved; a blank timeout is omitted', () => {
    expect(canSave(blankHookDraft())).toBe(false);
    expect('timeoutMs' in draftToBody({ ...blankHookDraft(), name: 'x', command: 'c' })).toBe(
      false,
    );
  });
  it('toggleIn adds and removes', () => {
    expect(toggleIn(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleIn(['a', 'b'], 'a')).toEqual(['b']);
  });
});

describe('canSave for a prompt hook', () => {
  const prompt = { ...blankHookDraft(), name: 'p', kind: 'prompt' as const };
  it('needs both instructions and a model', () => {
    expect(canSave({ ...prompt, instructions: 'x', model: 'm' })).toBe(true);
    expect(canSave({ ...prompt, instructions: 'x' })).toBe(false);
    expect(canSave({ ...prompt, model: 'm' })).toBe(false);
  });
});

describe('draftToBody', () => {
  it('sends the gate lists and filter it was given, trimmed', () => {
    const body = draftToBody({
      ...script(''),
      hosts: ['home'],
      folders: ['/w'],
      chatIds: ['c1'],
      filter: '  x  ',
    });
    expect(body.gate).toMatchObject({
      hosts: ['home'],
      folders: ['/w'],
      chatIds: ['c1'],
      filter: 'x',
    });
  });
});
