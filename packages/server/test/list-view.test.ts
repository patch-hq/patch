import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_LIST_VIEW } from '@patch/wire';
import { ListViewStore } from '../src/list-view.js';

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'patch-list-view-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('ListViewStore', () => {
  it('starts on the default, merges a change and keeps it across a restart', () => {
    const dataDir = tmp();
    const store = new ListViewStore({ dataDir });
    expect(store.get()).toEqual(DEFAULT_LIST_VIEW);
    store.set({ filter: 'working', groupSort: 'name' });
    expect(new ListViewStore({ dataDir }).get()).toEqual({
      ...DEFAULT_LIST_VIEW,
      filter: 'working',
      groupSort: 'name',
    });
  });

  it('answers every set, even one that changes nothing, but writes only a change', () => {
    const dataDir = tmp();
    const store = new ListViewStore({ dataDir });
    const seen = vi.fn();
    store.onChange(seen);
    store.set({ filter: 'all' });
    expect(seen).toHaveBeenCalledWith(DEFAULT_LIST_VIEW);
    expect(() => readFileSync(join(dataDir, 'list-view.json'))).toThrow();
  });

  it('reads a corrupt file as the default and says so', () => {
    const dataDir = tmp();
    writeFileSync(join(dataDir, 'list-view.json'), '{"filter":"sideways"}');
    const warn = vi.fn();
    expect(new ListViewStore({ dataDir, logger: { warn } }).get()).toEqual(DEFAULT_LIST_VIEW);
    expect(warn).toHaveBeenCalled();
  });
});
