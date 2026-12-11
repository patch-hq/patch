import { describe, expect, it } from 'vitest';
import { bold, bullets, heading, italic, numbered } from '../components/markdownToolbar.js';

describe('markdownToolbar', () => {
  it('wraps a selection and unwraps it again', () => {
    const once = bold('make it loud', 8, 12);
    expect(once.text).toBe('make it **loud**');
    expect(once.text.slice(once.start, once.end)).toBe('loud');
    expect(bold(once.text, once.start, once.end).text).toBe('make it loud');
  });

  it('puts the cursor between the marks when nothing is selected', () => {
    const out = italic('ab', 1, 1);
    expect(out).toEqual({ text: 'a__b', start: 2, end: 2 });
  });

  it('prefixes every selected line, and only those', () => {
    const out = bullets('one\ntwo\nthree', 0, 7);
    expect(out.text).toBe('- one\n- two\nthree');
  });

  it('toggles a prefix off when every line has it', () => {
    expect(bullets('- one\n- two', 0, 11).text).toBe('one\ntwo');
  });

  it('numbers lines from 1 and renumbers on a second press only to remove', () => {
    const out = numbered('a\nb\nc', 0, 5);
    expect(out.text).toBe('1. a\n2. b\n3. c');
    expect(numbered(out.text, out.start, out.end).text).toBe('a\nb\nc');
  });

  it('swaps a bullet for a number rather than stacking them', () => {
    expect(numbered('- a', 0, 3).text).toBe('1. a');
  });

  it('makes a heading of the cursor line, replacing any other level', () => {
    expect(heading('# Title\nbody', 2, 2).text).toBe('## Title\nbody');
    expect(heading('body', 0, 0).text).toBe('## body');
  });
});
