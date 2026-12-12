import { describe, expect, it } from 'vitest';
import { SPEECH_SKIPS, speakableText } from '../src/speakable.js';

// One test per entry on the skip list (spec/07 § What a call skips).
describe('speakableText: the skip list', () => {
  it('lists exactly the rules tested here', () => {
    expect(SPEECH_SKIPS).toEqual([
      'code block',
      'table',
      'image',
      'link target',
      'link reference definition',
      'bare URL',
      'emoji and symbols',
    ]);
  });

  it('code block: a fenced block is dropped, words around it read', () => {
    expect(speakableText('Here it is.\n```ts\nconst x = 1;\n```\nDone.')).toBe(
      'Here it is.\nDone.',
    );
    expect(speakableText('Tilde.\n~~~\nrm -rf x\n~~~\nEnd.')).toBe('Tilde.\nEnd.');
    expect(speakableText('Start.\n```\nnever closed\nstill code')).toBe('Start.');
  });

  it('table: header, separator and rows are dropped, with or without outer pipes', () => {
    const piped =
      'Prices:\n\n| Item | Cost |\n| --- | ---: |\n| Tea | £2 |\n| Cake | £3 |\n\nThat is all.';
    expect(speakableText(piped)).toBe('Prices:\nThat is all.');
    const bare = 'Before.\nItem | Cost\n--- | ---\nTea | £2\n\nAfter.';
    expect(speakableText(bare)).toBe('Before.\nAfter.');
    // A table row arriving on its own, as streamed lines do.
    expect(speakableText('| Tea | £2 |')).toBe('');
  });

  it('image: dropped, alt text and all', () => {
    expect(speakableText('Look ![a chart](https://x.y/c.png) here.')).toBe('Look here.');
  });

  it('link target: the label is read, the URL is not', () => {
    expect(speakableText('See [the PR](https://github.com/o/r/pull/1).')).toBe('See the PR.');
    expect(speakableText('Read [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) now')).toBe(
      'Read Foo now',
    );
    expect(speakableText('Read [the doc][1] now')).toBe('Read the doc now');
  });

  it('link reference definition: dropped', () => {
    expect(speakableText('Read [the doc][1].\n\n[1]: https://x.y/doc')).toBe('Read the doc.');
  });

  it('bare URL: dropped, and the sentence still ends', () => {
    expect(speakableText('It is at https://example.com/a/b?c=1. Next.')).toBe('It is at. Next.');
    expect(speakableText('Go to www.example.com for more')).toBe('Go to for more');
    expect(speakableText('Autolink <https://x.y/z> here')).toBe('Autolink here');
    expect(speakableText('Wiki https://en.wikipedia.org/wiki/Foo_(bar), then')).toBe('Wiki, then');
  });

  it('emoji and symbols: dropped', () => {
    expect(speakableText('Done ✅ and shipped 🚀 → next')).toBe('Done and shipped next');
  });
});

describe('speakableText: what is read', () => {
  it('reads the words of markup, not its marks', () => {
    expect(
      speakableText(
        '## Summary\n\n> quoted\n\n- **bold** item\n1. *second* item\n\n---\n\nRun `pnpm test` ~~now~~.',
      ),
    ).toBe('Summary.\nquoted\nbold item\nsecond item\nRun pnpm test now.');
  });

  it('reads anything not on the skip list as written', () => {
    const plain = 'Port it to C# and F#, fix #12, save to ~/projects/app and my_file_name.ts.';
    expect(speakableText(plain)).toBe(plain);
    expect(speakableText('a | b is a pipe in prose')).toBe('a | b is a pipe in prose');
  });
});
