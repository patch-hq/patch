// spec/14 § Drafts: two devices edit one draft; the newest EDIT wins, not the last to arrive. A write says when the
// person made the edit (`at`) and what its device clock read as it left (`sentAt`), so the server can place the edit
// on its own clock whatever that device's clock says, and tells the device that lost what it holds instead.

import { describe, it, expect, afterEach } from 'vitest';
import { startHarness, record, until, type E2EHarness } from './harness.js';

let h: E2EHarness | undefined;
afterEach(async () => {
  if (h) await h.close();
  h = undefined;
});

const MIN = 60_000;
const CHAT = 'draft-chat-1';

async function twoDevices() {
  h = await startHarness();
  const a = await h.connectSurface('srf-draft-a');
  const b = await h.connectSurface('srf-draft-b');
  const toA = record(a, [
    'composer_draft.updated',
    'composer_draft.cleared',
    'new_chat_draft.updated',
    'new_chat_draft.removed',
  ]);
  const toB = record(b, ['composer_draft.updated', 'composer_draft.cleared']);
  return { a, b, toA, toB };
}

const held = () => h!.built.composerDrafts.get(CHAT)?.text;

describe('e2e: the newest edit of a draft wins', () => {
  it('an old edit that arrives late loses, and its device is told what the server holds', async () => {
    const { a, b, toA } = await twoDevices();
    const now = Date.now();
    // B, online, types at 10:05 and it arrives first.
    b.send({
      type: 'composer_draft.set',
      chatId: CHAT,
      text: 'from B',
      at: now - MIN,
      sentAt: now,
    });
    await until(() => held() === 'from B', 3000, 'B is held');
    // A typed at 10:00 while offline and reconnects: its older text arrives last.
    toA.length = 0;
    a.send({
      type: 'composer_draft.set',
      chatId: CHAT,
      text: 'from A',
      at: now - 6 * MIN,
      sentAt: now,
    });
    await until(
      () => toA.some((e) => e.type === 'composer_draft.updated' && e.text === 'from B'),
      3000,
      'A is told what the server holds',
    );
    expect(held()).toBe('from B');
    const told = toA.find((e) => e.type === 'composer_draft.updated' && e.text === 'from B');
    // It says this is instead of what A sent, so A can tell a lost write from another device's edit.
    expect(told).toMatchObject({ instead: now - 6 * MIN });
  });

  it('a device clock that is hours wrong does not decide the order', async () => {
    const { a, b, toA } = await twoDevices();
    const now = Date.now();
    b.send({
      type: 'composer_draft.set',
      chatId: CHAT,
      text: 'from B',
      at: now - MIN,
      sentAt: now,
    });
    await until(() => held() === 'from B', 3000, 'B is held');
    // A's clock runs two hours ahead, so its stamp looks newer than everything. Its edit was made five minutes ago.
    const ahead = 2 * 60 * MIN;
    toA.length = 0;
    a.send({
      type: 'composer_draft.set',
      chatId: CHAT,
      text: 'from A, clock ahead',
      at: now + ahead - 5 * MIN,
      sentAt: now + ahead,
    });
    await until(
      () => toA.some((e) => e.type === 'composer_draft.updated' && e.text === 'from B'),
      3000,
      'A, whose clock is ahead, still loses an older edit',
    );
    expect(held()).toBe('from B');
    // A clock two hours behind does not make a genuinely newer edit lose.
    toA.length = 0;
    a.send({
      type: 'composer_draft.set',
      chatId: CHAT,
      text: 'from A, clock behind',
      at: now - ahead,
      sentAt: now - ahead + 30_000,
    });
    await until(
      () => held() === 'from A, clock behind',
      3000,
      'a newer edit wins whatever the clock',
    );
  });

  it('a removal that arrives late does not wipe a newer edit, and an old edit does not undo a newer removal', async () => {
    const { a, b, toA } = await twoDevices();
    const now = Date.now();
    b.send({
      type: 'composer_draft.set',
      chatId: CHAT,
      text: 'from B',
      at: now - MIN,
      sentAt: now,
    });
    await until(() => held() === 'from B', 3000, 'B is held');
    // A sent the draft at 10:00 (a removal) while offline; B's edit at 10:05 is newer.
    toA.length = 0;
    a.send({ type: 'composer_draft.clear', chatId: CHAT, at: now - 6 * MIN, sentAt: now });
    await until(
      () => toA.some((e) => e.type === 'composer_draft.updated' && e.text === 'from B'),
      3000,
      'A is told the draft lives on',
    );
    expect(held()).toBe('from B');
    // B removes it at 10:10; an edit made before that, arriving after, does not bring it back.
    b.send({ type: 'composer_draft.clear', chatId: CHAT, at: now, sentAt: now });
    await until(() => held() === undefined, 3000, 'removed');
    toA.length = 0;
    a.send({
      type: 'composer_draft.set',
      chatId: CHAT,
      text: 'older than the removal',
      at: now - 2 * MIN,
      sentAt: now,
    });
    await until(
      () => toA.some((e) => e.type === 'composer_draft.cleared' && typeof e.instead === 'number'),
      3000,
      'A is told it is removed',
    );
    expect(held()).toBeUndefined();
  });

  it('an older client, which sends no time, is taken as editing when its write arrives', async () => {
    const { a, b, toA } = await twoDevices();
    const now = Date.now();
    b.send({ type: 'composer_draft.set', chatId: CHAT, text: 'from B', at: now, sentAt: now });
    await until(() => held() === 'from B', 3000, 'B is held');
    toA.length = 0;
    a.send({ type: 'composer_draft.set', chatId: CHAT, text: 'from an old A' });
    await until(() => held() === 'from an old A', 3000, 'an old client write lands as today');
  });

  it('a new-chat draft is ordered the same way', async () => {
    const { a, b, toA } = await twoDevices();
    const now = Date.now();
    const draft = (text: string) => ({ id: 'nc-1', folder: '/tmp/x', text });
    b.send({ type: 'new_chat_draft.set', draft: draft('from B'), at: now - MIN, sentAt: now });
    await until(
      () => h!.built.newChatDrafts.list().some((d) => d.text === 'from B'),
      3000,
      'B is held',
    );
    toA.length = 0;
    a.send({
      type: 'new_chat_draft.set',
      draft: draft('from A'),
      at: now - 6 * MIN,
      sentAt: now,
    });
    await until(
      () => toA.some((e) => e.type === 'new_chat_draft.updated' && e.draft.text === 'from B'),
      3000,
      'A is told what the server holds',
    );
    expect(h!.built.newChatDrafts.list()[0]?.text).toBe('from B');
    toA.length = 0;
    a.send({ type: 'new_chat_draft.remove', id: 'nc-1', at: now - 6 * MIN, sentAt: now });
    await until(
      () => toA.some((e) => e.type === 'new_chat_draft.updated' && e.draft.text === 'from B'),
      3000,
      'a late removal is refused and A is told',
    );
    expect(h!.built.newChatDrafts.list()).toHaveLength(1);
  });
});
