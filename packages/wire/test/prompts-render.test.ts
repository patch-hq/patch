import { describe, expect, it } from 'vitest';
import {
  PromptRenderError,
  createCatalogue,
  promptTextProblems,
  renderPrompt,
  type PromptEntry,
} from '../src/index.js';

const entry = (over: Partial<PromptEntry> = {}): PromptEntry => ({
  id: 'test.prompt',
  group: 'Goal judge',
  title: 'Test',
  readBy: 'Read by a test',
  default: 'Goals: {goals}. Strictness {strictness}. History {history file}.',
  slots: [
    { name: 'goals', meaning: 'the goals', required: true },
    { name: 'strictness', meaning: 'how far to go', required: true },
    { name: 'history file', meaning: 'path', required: false },
  ],
  sentTo: { providers: ['claude'] },
  owner: 'patch',
  ...over,
});

const values = { goals: 'ship', strictness: 'full', 'history file': '/tmp/h.txt' };

describe('renderPrompt', () => {
  it('fills every declared slot, including a name with a space', () => {
    expect(renderPrompt(entry(), values)).toBe('Goals: ship. Strictness full. History /tmp/h.txt.');
  });

  it('fills a slot more than once', () => {
    const e = entry({ default: '{goals} and again {goals} {strictness}' });
    expect(renderPrompt(e, values)).toBe('ship and again ship full');
  });

  it('leaves braces that are not slots alone: JSON examples stay literal', () => {
    const e = entry({ default: '{goals} {strictness} {"decision":"pass"} {other} {}' });
    expect(renderPrompt(e, values)).toBe('ship full {"decision":"pass"} {other} {}');
  });

  it('does not rescan a value: a value containing a slot name is not filled again', () => {
    expect(renderPrompt(entry(), { ...values, goals: '{strictness} and $& and $1' })).toBe(
      'Goals: {strictness} and $& and $1. Strictness full. History /tmp/h.txt.',
    );
  });

  it('renders the text it is given in place of the default', () => {
    expect(renderPrompt(entry(), values, '{goals}/{strictness}')).toBe('ship/full');
  });

  it('throws, naming the prompt and slot, when a value is missing', () => {
    const { strictness: _s, ...missing } = values;
    expect(() => renderPrompt(entry(), missing)).toThrow(PromptRenderError);
    try {
      renderPrompt(entry(), missing);
    } catch (err) {
      expect(err).toBeInstanceOf(PromptRenderError);
      expect((err as PromptRenderError).promptId).toBe('test.prompt');
      expect((err as PromptRenderError).slot).toBe('strictness');
      expect((err as Error).message).toBe(
        'prompt test.prompt: no value was given for {strictness}',
      );
    }
  });

  it('does not need a value for an optional slot the text does not use', () => {
    const { 'history file': _h, ...noHistory } = values;
    expect(renderPrompt(entry(), noHistory, '{goals} {strictness}')).toBe('ship full');
  });

  it('throws when a value is given for a slot the entry does not declare', () => {
    expect(() => renderPrompt(entry(), { ...values, goal: 'typo' })).toThrow(
      'prompt test.prompt: has no slot called {goal}',
    );
  });

  it('throws when a required slot is no longer in the text', () => {
    expect(() => renderPrompt(entry(), values, 'no slots here')).toThrow(
      'prompt test.prompt: the text no longer contains {goals}',
    );
  });

  it('returns text with no slots as it is', () => {
    const e = entry({ default: 'Fixed {braces}.', slots: [] });
    expect(renderPrompt(e, {})).toBe('Fixed {braces}.');
  });

  it('treats regexp characters in a slot name literally', () => {
    const e = entry({
      default: 'a {x.y} b {xzy}',
      slots: [{ name: 'x.y', meaning: '', required: true }],
    });
    expect(renderPrompt(e, { 'x.y': '1' })).toBe('a 1 b {xzy}');
  });
});

describe('promptTextProblems', () => {
  it('accepts the default', () => {
    expect(promptTextProblems(entry(), entry().default)).toEqual([]);
  });

  it('refuses empty text unless the entry allows it', () => {
    expect(promptTextProblems(entry({ slots: [] }), '  ')).toEqual(['the text cannot be empty']);
    expect(promptTextProblems(entry({ slots: [], allowEmpty: true }), '')).toEqual([]);
  });

  it('refuses a removed required slot, but not a removed optional one', () => {
    expect(promptTextProblems(entry(), '{strictness} only')).toEqual(['it must keep {goals}']);
    expect(promptTextProblems(entry(), '{goals} {strictness}')).toEqual([]);
  });

  it('refuses an unknown identifier-shaped token once, and ignores JSON and spaced braces', () => {
    expect(
      promptTextProblems(entry(), '{goals} {strictness} {gaols} {gaols} {"a":1} {a b} {}'),
    ).toEqual(['{gaols} is not a slot of this prompt']);
  });

  it('reports every problem', () => {
    expect(promptTextProblems(entry(), '{nope}')).toEqual([
      'it must keep {goals}',
      'it must keep {strictness}',
      '{nope} is not a slot of this prompt',
    ]);
  });
});

describe('createCatalogue', () => {
  it('looks entries up by id', () => {
    const a = entry({ id: 'a' });
    const catalogue = createCatalogue([a, entry({ id: 'b' })]);
    expect(catalogue.all).toHaveLength(2);
    expect(catalogue.get('a')).toBe(a);
    expect(catalogue.has('b')).toBe(true);
    expect(catalogue.has('c')).toBe(false);
  });

  it('throws for an unknown id', () => {
    expect(() => createCatalogue([]).get('x')).toThrow('prompt catalogue: no prompt called x');
  });

  it('refuses a duplicate id', () => {
    expect(() => createCatalogue([entry(), entry()])).toThrow(
      'prompt catalogue: test.prompt is declared twice',
    );
  });

  it('refuses a slot declared twice', () => {
    const slot = { name: 'goals', meaning: '', required: false };
    expect(() => createCatalogue([entry({ default: 'x', slots: [slot, slot] })])).toThrow(
      'prompt catalogue: test.prompt declares a slot twice',
    );
  });

  it('refuses a default its own rules would not accept', () => {
    expect(() => createCatalogue([entry({ default: 'no slots' })])).toThrow(
      'the default of test.prompt is invalid: it must keep {goals}; it must keep {strictness}',
    );
  });

  it('accepts an empty default only where empty is allowed', () => {
    expect(() =>
      createCatalogue([entry({ default: '', slots: [], allowEmpty: true })]),
    ).not.toThrow();
    expect(() => createCatalogue([entry({ default: '', slots: [] })])).toThrow('cannot be empty');
  });
});
