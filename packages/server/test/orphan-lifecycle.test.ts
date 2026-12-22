// A host that no longer has a chat answers a lifecycle request with chat_not_found; the server then applies it.

import type { ChatStateEvent, WireEvent } from '@patch/wire';
import { describe, expect, it } from 'vitest';
import { LiveChatState } from '../src/live-chat-state.js';
import { ORPHAN_WINDOW_MS, OrphanLifecycle } from '../src/orphan-lifecycle.js';
import { Roster } from '../src/roster.js';
import { openDb } from './records/fixture.js';

const logger = { warn: () => undefined, error: () => undefined };
const notFound = (chatId: string): WireEvent =>
  ({ type: 'chat.error', chatId, error: { code: 'chat_not_found', message: 'gone' } }) as WireEvent;
const archive = (chatId: string): WireEvent =>
  ({ type: 'chat.archive_request', chatId, archived: true }) as WireEvent;

async function build() {
  let now = 1_000_000_000;
  const roster = new Roster(await openDb(), () => now);
  const state = new LiveChatState({ roster, logger, now: () => now });
  await state.open('c1');
  await state.observe({
    type: 'chat.spawned',
    chatId: 'c1',
    hostId: 'h1',
    folder: '/p',
  } as WireEvent);
  const sent: ChatStateEvent[] = [];
  const orphans = new OrphanLifecycle({
    chatState: state,
    broadcast: (s) => sent.push(s),
    logger,
    now: () => now,
  });
  return { roster, orphans, sent, advance: (ms: number) => (now += ms) };
}

describe('OrphanLifecycle', () => {
  it('archives a chat its owner host no longer has, and tells surfaces', async () => {
    const { roster, orphans, sent } = await build();
    orphans.requested('h1', archive('c1'));
    await orphans.heard(notFound('c1'), 'h1');
    expect((await roster.get('c1'))!.status).toBe('archived');
    expect(sent).toHaveLength(1);
  });

  it('hides an orphan the same way', async () => {
    const { roster, orphans } = await build();
    orphans.requested('h1', { type: 'chat.hide_request', chatId: 'c1', hidden: true } as WireEvent);
    await orphans.heard(notFound('c1'), 'h1');
    expect((await roster.get('c1'))!.hidden).toBe(true);
  });

  it('ignores a chat_not_found from a host that does not own the chat', async () => {
    const { roster, orphans, sent } = await build();
    orphans.requested('h1', archive('c1'));
    await orphans.heard(notFound('c1'), 'h2');
    expect((await roster.get('c1'))!.status).toBe('active');
    expect(sent).toHaveLength(0);
  });

  it('ignores a chat_not_found when no request is waiting on it', async () => {
    const { roster, orphans } = await build();
    await orphans.heard(notFound('c1'), 'h1');
    expect((await roster.get('c1'))!.status).toBe('active');
  });

  it('ignores a chat_not_found that comes long after the request', async () => {
    const { roster, orphans, advance } = await build();
    orphans.requested('h1', archive('c1'));
    advance(ORPHAN_WINDOW_MS + 1);
    await orphans.heard(notFound('c1'), 'h1');
    expect((await roster.get('c1'))!.status).toBe('active');
  });
});
