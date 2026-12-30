import { describe, expect, it } from 'vitest';
import { activeToken } from '../src/index.js';

describe('activeToken', () => {
  it('is active at the very start of the message', () => {
    expect(activeToken('/pl', 3, '/')).toEqual({ start: 0, query: 'pl' });
  });

  it('opens mid-message, right after a space', () => {
    const text = 'please run /pl';
    expect(activeToken(text, text.length, '/')).toEqual({ start: 11, query: 'pl' });
  });

  it('opens right after a newline', () => {
    const text = 'first line\n/pl';
    expect(activeToken(text, text.length, '/')).toEqual({ start: 11, query: 'pl' });
  });

  it('is not active when the slash does not begin a word', () => {
    // No whitespace before the `/` — e.g. a URL fragment or a typo.
    expect(activeToken('foo/bar', 7, '/')).toBeNull();
  });

  it('is not active once the token has been closed with a space', () => {
    expect(activeToken('/plant and then some', 8, '/')).toBeNull();
  });

  it('reflects the query at the CURSOR, not at the end of the text', () => {
    // Cursor sits inside the token, with more text typed after it.
    expect(activeToken('/plant more text', 3, '/')).toEqual({ start: 0, query: 'pl' });
  });

  it('is not active with no slash at all', () => {
    expect(activeToken('hello', 5, '/')).toBeNull();
  });

  it('is active with an empty query right after the slash', () => {
    expect(activeToken('hi /', 4, '/')).toEqual({ start: 3, query: '' });
  });
});

describe('activeToken for jobs', () => {
  it('opens at the start of the message and after whitespace', () => {
    expect(activeToken('#', 1, '#')).toEqual({ start: 0, query: '' });
    expect(activeToken('run #tim', 8, '#')).toEqual({ start: 4, query: 'tim' });
    expect(activeToken('a\n#x', 4, '#')).toEqual({ start: 2, query: 'x' });
  });
  it('does not open mid-word, once closed, or for a slash', () => {
    expect(activeToken('wow#', 4, '#')).toBeNull();
    expect(activeToken('#job ', 5, '#')).toBeNull();
    expect(activeToken('/job', 4, '#')).toBeNull();
  });
});
