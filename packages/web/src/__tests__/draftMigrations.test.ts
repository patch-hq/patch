import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  COMPOSER_DRAFT_PREFIX,
  COMPOSER_IMPORTED_KEY,
  NEW_CHAT_DRAFTS_KEY,
  NEW_CHAT_IMPORTED_KEY,
  type KeyValueStorage,
} from '@patch/client';
import {
  COMPOSER_DRAFTS_BLOB,
  migrateWebDrafts,
  NEW_CHAT_DRAFTS_BLOB,
} from '../lib/draftMigrations.js';

const memory = (seed: Record<string, string>): KeyValueStorage & { held: Map<string, string> } => {
  const held = new Map(Object.entries(seed));
  return {
    held,
    getString: (key) => held.get(key),
    set: (key, value) => void held.set(key, value),
    remove: (key) => void held.delete(key),
    keys: (prefix) => [...held.keys()].filter((k) => k.startsWith(prefix)),
  };
};
const draft = (id: string, text: string) => ({ id, folder: '/w', text, updatedAt: 1 });

afterEach(() => vi.restoreAllMocks());

describe('the drafts the web kept as one blob each', () => {
  it('moves composer drafts to one key per chat, kept as imported, and removes the blob', () => {
    const storage = memory({ [COMPOSER_DRAFTS_BLOB]: JSON.stringify({ a: 'text', b: 'more' }) });
    migrateWebDrafts(storage);
    expect(storage.held.get(COMPOSER_DRAFT_PREFIX + 'a')).toBe('text');
    expect(JSON.parse(storage.held.get(COMPOSER_IMPORTED_KEY)!)).toEqual(['a', 'b']);
    expect(storage.held.has(COMPOSER_DRAFTS_BLOB)).toBe(false);
  });

  it('moves new-chat drafts in their order, marking those with text imported, and removes the blob', () => {
    const drafts = { a: draft('a', 'one'), b: draft('b', ''), c: draft('c', 'three') };
    const storage = memory({
      [NEW_CHAT_DRAFTS_BLOB]: JSON.stringify({ drafts, order: ['c', 'gone', 'a'] }),
    });
    migrateWebDrafts(storage);
    expect(JSON.parse(storage.held.get(NEW_CHAT_DRAFTS_KEY)!).order).toEqual(['c', 'a', 'b']);
    expect(JSON.parse(storage.held.get(NEW_CHAT_IMPORTED_KEY)!)).toEqual(['c', 'a']);
    expect(storage.held.has(NEW_CHAT_DRAFTS_BLOB)).toBe(false);
  });

  it('keeps the blob until its drafts are written', () => {
    const storage = memory({ [COMPOSER_DRAFTS_BLOB]: JSON.stringify({ a: 'text' }) });
    const set = vi.spyOn(storage, 'set').mockImplementation((key) => {
      if (key.startsWith(COMPOSER_DRAFT_PREFIX)) throw new Error('disk full');
    });
    expect(() => migrateWebDrafts(storage)).toThrow('disk full');
    set.mockRestore();
    expect(storage.held.has(COMPOSER_DRAFTS_BLOB)).toBe(true);
  });

  it('drops a blob it cannot read, loudly, and does nothing once the blobs are gone', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const storage = memory({ [COMPOSER_DRAFTS_BLOB]: '{' });
    migrateWebDrafts(storage);
    migrateWebDrafts(storage);
    expect(error).toHaveBeenCalledTimes(1);
    expect([...storage.held.keys()]).toEqual([]);
  });
});
