import { describe, test, expect } from 'vitest';
import {
  stripMarkdownForSpeech,
  extractSentences,
  withoutSymbols,
} from '../src/audio/speechText.js';

describe('stripMarkdownForSpeech', () => {
  test('keeps underscores inside a word (file and identifier names) but still drops _emphasis_', () => {
    expect(stripMarkdownForSpeech('Open my_file_name.ts and read MAX_RETRY_COUNT')).toBe(
      'Open my_file_name.ts and read MAX_RETRY_COUNT',
    );
    expect(stripMarkdownForSpeech('This is _really_ and __very__ good')).toBe(
      'This is really and very good',
    );
  });

  test('drops heading #, emphasis, rules and emoji; keeps the words', () => {
    const md = [
      '## 🍎 Endozoochory — Fleshy Fruit',
      '**Why July?** Peak *sunlight* = maximum sugar.',
      '',
      '---',
      '',
      '- Strawberries, raspberries',
    ].join('\n');
    const out = stripMarkdownForSpeech(md);
    expect(out).not.toMatch(/[#*_>|]/);
    expect(out).not.toMatch(/🍎/);
    expect(out).toContain('Endozoochory');
    expect(out).toContain('Why July?');
    expect(out).toContain('Peak sunlight = maximum sugar.');
    expect(out).toContain('Strawberries, raspberries');
  });

  test('drops fenced code blocks entirely but keeps inline code words', () => {
    const out = stripMarkdownForSpeech('Set `window` to 45. \n```\ncode here\n```\nDone.');
    expect(out).toContain('Set window to 45.');
    expect(out).toContain('Done.');
    expect(out).not.toContain('code here');
  });

  test('is a no-op on already-plain prose', () => {
    expect(stripMarkdownForSpeech('It fired fine at 17:00 today.')).toBe(
      'It fired fine at 17:00 today.',
    );
  });
});

describe('stripMarkdownForSpeech — link urls with parentheses', () => {
  test('drops the whole url, not up to its first ")"', () => {
    expect(
      stripMarkdownForSpeech('See [Mercury](https://en.wikipedia.org/wiki/Mercury_(planet)) now'),
    ).toBe('See Mercury now');
  });
});

describe('extractSentences', () => {
  test('splits on sentence-final punctuation followed by whitespace', () => {
    const { sentences, rest } = extractSentences('Hello there. How are you? I am fine');
    expect(sentences).toEqual(['Hello there.', 'How are you?']);
    expect(rest).toBe(' I am fine');
  });

  test('does not split mid-number or before more text arrives', () => {
    // "3.14" must not split; a trailing "." with nothing after it waits.
    const { sentences, rest } = extractSentences('Pi is 3.14 and that.');
    expect(sentences).toEqual([]);
    expect(rest).toBe('Pi is 3.14 and that.');
  });

  test('treats newlines as boundaries (lists/headings speak as units)', () => {
    const { sentences, rest } = extractSentences('Peas\nBroad beans\nrunner');
    expect(sentences).toEqual(['Peas', 'Broad beans']);
    expect(rest).toBe('runner');
  });

  test('a code block is one unit, so the skip list drops it whole as it streams', () => {
    const open = extractSentences('Here.\n```ts\nconst a = 1;\n');
    expect(open.sentences).toEqual(['Here.']);
    expect(open.rest).toBe('```ts\nconst a = 1;\n');
    const closed = extractSentences(`${open.rest}const b = 2;\n\`\`\`\nAfter.\n`);
    expect(closed.sentences).toEqual(['```ts\nconst a = 1;\nconst b = 2;\n```', 'After.']);
    expect(closed.sentences.map(stripMarkdownForSpeech)).toEqual(['', 'After.']);
  });
});

describe('withoutSymbols', () => {
  test('removes emoji of every shape and keeps the words and punctuation', () => {
    const out = withoutSymbols(
      'Choo choo 🚂! Thumbs 👍🏽, flag 🇬🇧, family 👨‍👩‍👧, heart ❤️, 1️⃣ go → now ✓.',
    );
    expect(out).not.toMatch(/\p{Extended_Pictographic}|‍|️|⃣|[\u{1F1E6}-\u{1F1FF}]/u);
    expect(out).toContain('Choo choo');
    expect(out).toContain('go');
    expect(out).toContain('now');
  });
});
