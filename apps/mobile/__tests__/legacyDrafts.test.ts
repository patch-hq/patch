import { describe, expect, it } from 'vitest';
import { NEW_CHAT_DRAFTS_KEY, NEW_CHAT_PENDING_KEY, type KeyValueStorage } from '@patch/client';
import { LEGACY_NEW_CHAT_KEY, migrateLegacyNewChatDraft } from '../src/lib/legacyDrafts';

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

describe('the new-chat text kept as a chat’s composer draft', () => {
  it('becomes a new-chat draft owed to the server, and the old key goes', () => {
    const storage = memory({ [LEGACY_NEW_CHAT_KEY]: 'half a thought' });
    migrateLegacyNewChatDraft(storage);
    const { drafts, order } = JSON.parse(storage.held.get(NEW_CHAT_DRAFTS_KEY)!);
    expect(order).toHaveLength(1);
    expect(drafts[order[0]]).toMatchObject({ folder: '', text: 'half a thought' });
    expect(JSON.parse(storage.held.get(NEW_CHAT_PENDING_KEY)!)).toEqual(order);
    expect(storage.held.has(LEGACY_NEW_CHAT_KEY)).toBe(false);
  });

  it('drops a blank one and does nothing when there is none', () => {
    const blank = memory({ [LEGACY_NEW_CHAT_KEY]: '  ' });
    migrateLegacyNewChatDraft(blank);
    migrateLegacyNewChatDraft(blank);
    expect([...blank.held.keys()]).toEqual([]);
  });
});
