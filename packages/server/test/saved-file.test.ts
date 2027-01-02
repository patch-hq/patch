import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { parseKnownKeys, readSaved } from '../src/saved-file.js';

const Item = z.object({ id: z.string(), size: z.number(), note: z.string().optional() }).strict();
const File = z
  .object({
    items: z.array(Item),
    look: z.object({ dark: z.boolean(), zoom: z.number() }).strict(),
  })
  .partial()
  .strict();

let dir: string;
let path: string;
const logger = { warn: vi.fn(), error: vi.fn() };
const read = (value: unknown, defaults?: unknown) => {
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  return readSaved(path, File, logger, defaults);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-saved-file-'));
  path = join(dir, 'file.json');
  vi.clearAllMocks();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('readSaved', () => {
  it('reads a good file as it is and says nothing', () => {
    const good = { items: [{ id: 'a', size: 1 }] };
    expect(read(good)).toEqual(good);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    expect(existsSync(`${path}.unread`)).toBe(false);
  });

  it('a missing file is undefined', () => {
    expect(readSaved(path, File, logger)).toBeUndefined();
  });

  it('drops keys this version does not have, at any depth, without calling them lost', () => {
    expect(read({ old: 1, items: [{ id: 'a', size: 1, colour: 'red' }] })).toEqual({
      items: [{ id: 'a', size: 1 }],
    });
    expect(logger.warn.mock.calls[0]![0]).toMatchObject({ keys: ['items.0.colour', 'old'] });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('a wrong value it can do without goes alone; one it cannot takes the item with it', () => {
    const items = [
      { id: 'a', size: 'big' },
      { id: 'b', size: 2, note: 7 },
      { size: 3 },
      { id: 'd', size: 4 },
    ];
    expect(read({ items })).toEqual({
      items: [
        { id: 'b', size: 2 },
        { id: 'd', size: 4 },
      ],
    });
  });

  it('two faults in one item do not reach the item after it', () => {
    const items = [
      { id: 1, size: 'x', note: 2 },
      { id: 'b', size: 2, note: 'kept' },
    ];
    expect(read({ items })).toEqual({ items: [{ id: 'b', size: 2, note: 'kept' }] });
  });

  it('a wrong or missing value takes its default and leaves the ones beside it', () => {
    const defaults = { look: { dark: false, zoom: 1 } };
    expect(read({ look: { dark: 'yes', zoom: 3 } }, defaults)).toEqual({
      look: { dark: false, zoom: 3 },
    });
    expect(read({ look: { dark: true } }, defaults)).toEqual({ look: { dark: true, zoom: 1 } });
  });

  it('keeps the file as it was beside it when something was lost', () => {
    const before = JSON.stringify({ items: [{ id: 'a' }] });
    expect(read(before)).toEqual({ items: [] });
    expect(readFileSync(`${path}.unread`, 'utf8')).toBe(before);
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it('a file that is not JSON, or not this kind of thing at all, reads as none', () => {
    expect(read('{half')).toBeUndefined();
    expect(read('[1]')).toBeUndefined();
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it('ends on a default the schema refuses', () => {
    expect(read({ look: { dark: 'yes', zoom: 1 } }, { look: { dark: 'no' } })).toEqual({});
  });

  it('a thousand bad items go in one reading', () => {
    const items = Array.from({ length: 5000 }, (_, i) => ({ id: `${i}`, size: i % 5 ? 'x' : i }));
    expect(read({ items })?.items).toHaveLength(1000);
  });
});

describe('parseKnownKeys', () => {
  it('ignores an unknown key and still refuses a wrong value', () => {
    expect(parseKnownKeys(Item, { id: 'a', size: 1, gone: true })).toEqual({ id: 'a', size: 1 });
    expect(() => parseKnownKeys(Item, { id: 'a', size: 'x', gone: true })).toThrow();
  });
});
