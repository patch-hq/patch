import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COMPOSER_DRAFT_PREFIX,
  COMPOSER_IMPORTED_KEY,
  importComposerDrafts,
  importNewChatDrafts,
  NEW_CHAT_DRAFTS_KEY,
  NEW_CHAT_IMPORTED_KEY,
} from '../../src/index.js';
import { memory, platformBase } from '../memory.js';

const storage = platformBase.storage;
const draft = (id: string, text: string) => ({ id, folder: '', text, updatedAt: 1 });
const json = (key: string) => JSON.parse(memory.get(key)!);

beforeEach(() => memory.clear());

describe('importing drafts kept elsewhere', () => {
  it('writes composer drafts per chat and marks each imported, on top of those already marked', () => {
    memory.set(COMPOSER_IMPORTED_KEY, '["old"]');
    importComposerDrafts(storage, { a: 'text', b: '  ' });
    expect(memory.get(COMPOSER_DRAFT_PREFIX + 'a')).toBe('text');
    expect(memory.has(COMPOSER_DRAFT_PREFIX + 'b')).toBe(false);
    expect(json(COMPOSER_IMPORTED_KEY)).toEqual(['old', 'a']);
  });

  it('writes new-chat drafts in order ahead of those held, and marks those with text imported', () => {
    importNewChatDrafts(storage, [draft('held', 'kept')]);
    importNewChatDrafts(storage, [draft('a', 'one'), draft('blank', ' ')]);
    expect(json(NEW_CHAT_DRAFTS_KEY).order).toEqual(['a', 'blank', 'held']);
    expect(Object.keys(json(NEW_CHAT_DRAFTS_KEY).drafts).sort()).toEqual(['a', 'blank', 'held']);
    expect(json(NEW_CHAT_IMPORTED_KEY)).toEqual(['held', 'a']);
  });

  it('reads what is held that cannot be read as nothing, loudly, and carries on', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    memory.set(NEW_CHAT_DRAFTS_KEY, '{');
    memory.set(NEW_CHAT_IMPORTED_KEY, '{');
    importNewChatDrafts(storage, [draft('a', 'one')]);
    expect(error).toHaveBeenCalledTimes(2);
    expect(json(NEW_CHAT_DRAFTS_KEY).order).toEqual(['a']);
    expect(json(NEW_CHAT_IMPORTED_KEY)).toEqual(['a']);
    error.mockRestore();
  });
});
