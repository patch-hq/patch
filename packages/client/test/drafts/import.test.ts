import { beforeEach, describe, expect, it } from 'vitest';
import {
  COMPOSER_DRAFT_PREFIX,
  COMPOSER_PENDING_KEY,
  importComposerDrafts,
  importNewChatDrafts,
  NEW_CHAT_DRAFTS_KEY,
  NEW_CHAT_PENDING_KEY,
} from '../../src/index.js';
import { memory, platformBase } from '../memory.js';

const storage = platformBase.storage;
const draft = (id: string, text: string) => ({ id, folder: '', text, updatedAt: 1 });
const json = (key: string) => JSON.parse(memory.get(key)!);

beforeEach(() => memory.clear());

describe('importing drafts kept elsewhere', () => {
  it('writes composer drafts per chat and owes each to the server, on top of what was owed', () => {
    memory.set(COMPOSER_PENDING_KEY, '["old"]');
    importComposerDrafts(storage, { a: 'text', b: '  ' });
    expect(memory.get(COMPOSER_DRAFT_PREFIX + 'a')).toBe('text');
    expect(memory.has(COMPOSER_DRAFT_PREFIX + 'b')).toBe(false);
    expect(json(COMPOSER_PENDING_KEY)).toEqual(['old', 'a']);
  });

  it('writes new-chat drafts in order ahead of those held, and owes those with text', () => {
    importNewChatDrafts(storage, [draft('held', 'kept')]);
    importNewChatDrafts(storage, [draft('a', 'one'), draft('blank', ' ')]);
    expect(json(NEW_CHAT_DRAFTS_KEY).order).toEqual(['a', 'blank', 'held']);
    expect(Object.keys(json(NEW_CHAT_DRAFTS_KEY).drafts).sort()).toEqual(['a', 'blank', 'held']);
    expect(json(NEW_CHAT_PENDING_KEY)).toEqual(['held', 'a']);
  });
});
