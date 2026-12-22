// What a page on a screen remembers, and how a message is drawn (spec/16 § The page box).

import { describe, it, expect } from 'vitest';
import { pageDocument, savedState } from '../screen/pageState.js';
import { blocksOf, drawMessage } from '../screen/richText.js';

describe('pageDocument', () => {
  it('puts the state ahead of the page, after its doctype', () => {
    const doc = pageDocument('<!doctype html><p>hi</p>', '{"done":[1]}');
    expect(doc).toMatch(/^<!doctype html><script>window\.patch=\{state:\{"done":\[1\]\}/);
    expect(doc.endsWith('<p>hi</p>')).toBe(true);
    expect(pageDocument('<p>x</p>', null)).toContain('state:null');
  });
  it('cannot be closed early by what was saved', () => {
    const doc = pageDocument('', JSON.stringify('</script><b>'));
    expect(doc.match(/<\/script>/g)).toHaveLength(1);
  });
});

describe('savedState', () => {
  it('takes only a save, and refuses one too big to keep', () => {
    expect(savedState({ type: 'patch.screen.save', state: '[1]' })).toBe('[1]');
    expect(savedState({ type: 'other', state: '[1]' })).toBeNull();
    expect(savedState('x')).toBeNull();
    expect(() => savedState({ type: 'patch.screen.save', state: 'x'.repeat(16_001) })).toThrow();
  });
});

describe('a message', () => {
  it('is split into headings, lists and paragraphs', () => {
    expect(blocksOf('## Veg\n\nPeel\nthem.\n\n- carrots\n2. boil\n```\na  b\n```')).toEqual([
      { kind: 'h', text: 'Veg' },
      { kind: 'p', text: 'Peel them.' },
      { kind: 'li', mark: '•', text: 'carrots' },
      { kind: 'li', mark: '2.', text: 'boil' },
      { kind: 'pre', text: 'a  b' },
    ]);
  });
  it('is drawn as text, never as markup', () => {
    const e = document.createElement('div');
    drawMessage(e, 'Rest it **30 min** <img src=x>');
    expect(e.querySelector('b')!.textContent).toBe('30 min');
    expect(e.querySelector('img')).toBeNull();
    expect(e.textContent).toBe('Rest it 30 min <img src=x>');
  });
});
