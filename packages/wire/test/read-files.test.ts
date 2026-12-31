import { describe, expect, it } from 'vitest';
import { fitFiles, readFiles } from '../src/rows/index.js';

type Read = Parameters<typeof readFiles>[0][number];

const SHA = 'a'.repeat(64);
const read = (path: string, toolResult?: unknown, toolIsError = false): Read => ({
  call: { tool: 'Read', toolArgs: { file_path: path } },
  ...(toolResult === undefined ? {} : { result: { tool: 'Read', toolResult, toolIsError } }),
});
const never = (): boolean => false;
const previewOf = (path: string, result: unknown) =>
  readFiles([read(path, result)], 'c1', never)[0]?.preview;

describe('readFiles', () => {
  it('draws an image from the blob store, or from its own bytes while live', () => {
    const image = (source: object) => [{ type: 'image', source }];
    expect(
      previewOf('/a/x.png', image({ type: 'blob', $blob: SHA, media_type: 'image/png' })),
    ).toMatchObject({ kind: 'image', image: { src: `/api/chats/c1/blob/${SHA}` } });
    expect(
      previewOf('/a/x.png', {
        content: image({ type: 'base64', data: 'AAAA', media_type: 'image/png' }),
      }),
    ).toMatchObject({ kind: 'image', image: { src: 'data:image/png;base64,AAAA' } });
  });

  it("draws text without Read's line numbers, in every shape a result takes", () => {
    const text = '     1→const a = 1;\n2\t  a;';
    const drawn = { kind: 'text', text: 'const a = 1;\n  a;' };
    expect(previewOf('/a.ts', text)).toEqual(drawn);
    expect(previewOf('/a.ts', [{ type: 'text', text }])).toEqual(drawn);
    expect(previewOf('/a.ts', { content: [{ type: 'text', text }] })).toEqual(drawn);
    expect(previewOf('/a.ts', { $blob: SHA, bytes: 9000, preview: text })).toEqual(drawn);
  });

  it('draws a PDF and a result with nothing to show as a file', () => {
    expect(previewOf('/a.PDF', 'PDF file read: /a.PDF')).toEqual({ kind: 'file' });
    expect(previewOf('/a.bin', { lines: 3 })).toEqual({ kind: 'file' });
  });

  it('keeps a read that may still return, and drops one that failed or never did', () => {
    const calls = [read('/live'), read('/failed', 'No such file', true)];
    expect(readFiles(calls, 'c1', () => true)).toEqual([
      { path: '/live', name: 'live', preview: { kind: 'reading' } },
    ]);
    expect(readFiles(calls, 'c1', never)).toEqual([]);
  });

  it('lists a file once, where it was first read, and ignores other tools', () => {
    const files = readFiles(
      [
        read('/a.ts', '1\ttop'),
        { call: { tool: 'Bash', toolArgs: { command: 'ls' } } },
        read('/b.ts', '1\tb'),
        read('/a.ts', '90\tbottom'),
        read('/a.ts'),
      ],
      'c1',
      () => true,
    );
    expect(files.map((f) => [f.name, f.preview])).toEqual([
      ['a.ts', { kind: 'text', text: 'top' }],
      ['b.ts', { kind: 'text', text: 'b' }],
    ]);
  });
});

describe('fitFiles', () => {
  const files = (n: number) =>
    readFiles(
      Array.from({ length: n }, (_, i) => read(`/${i}`, 'x')),
      'c1',
      never,
    );
  it('counts what does not fit in the last slot', () => {
    expect(fitFiles(files(5), 5)).toMatchObject({ more: 0 });
    const { shown, more } = fitFiles(files(18), 5);
    expect([shown.length, more]).toEqual([4, 14]);
  });
});
