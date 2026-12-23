// A chat's screen session rides its row, so a surface that connects late is told it by the server,
// and a host that reports none (restart, reconnect) clears what the row held.

import { describe, expect, it } from 'vitest';
import type { ChatStateEvent, ScreenSessionView } from '@patch/wire';
import { rowOnState, spawnedRow, stateEventOf } from '../src/chat-row.js';

const session: ScreenSessionView = { driver: 'agent', since: 5, action: 'Clicking' };
const spawned = () => spawnedRow({ chatId: 'c1', hostId: 'h1', folder: '/f' }, null, 1);
const frame = (screen?: ScreenSessionView | null) =>
  ({
    type: 'chat.state',
    chatId: 'c1',
    hostId: 'h1',
    ...(screen !== undefined ? { screen } : {}),
  }) as ChatStateEvent;
const apply = (was: ReturnType<typeof spawned>, e: ChatStateEvent) =>
  rowOnState(was, e, 2, new Set());

describe('a chat row’s screen session', () => {
  it('holds what the host reported and hands it to a surface that joins later', () => {
    const row = apply(spawned(), frame(session));
    expect(row.screen).toEqual(session);
    expect(stateEventOf(row, undefined, undefined).screen).toEqual(session);
  });

  it('keeps it across a frame that says nothing of it', () => {
    const row = apply(apply(spawned(), frame(session)), frame());
    expect(row.screen).toEqual(session);
  });

  it('clears it when the host reports none, as a reconnecting host does', () => {
    const row = apply(apply(spawned(), frame(session)), frame(null));
    expect(row.screen).toBeNull();
    expect(stateEventOf(row, undefined, undefined).screen).toBeNull();
  });

  it('says nothing for a chat whose host never reported', () => {
    expect(stateEventOf(spawned(), undefined, undefined).screen).toBeUndefined();
  });
});
