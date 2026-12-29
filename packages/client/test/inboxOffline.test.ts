import { describe, expect, it } from 'vitest';
import type { ChatStatusInfo } from '@patch/wire';
import {
  awaitsReply,
  inboxEmptyLines,
  inboxQueue,
  type ChatRow,
  type HostPresence,
} from '../src/index.js';

const away = (state = 'host_offline'): ChatStatusInfo => ({
  state,
  since: 0,
  away: 'offline',
  awaySince: 0,
  hostName: 'MacBook',
});

const row = (over: Partial<ChatRow> = {}): ChatRow =>
  ({
    chatId: 'c1',
    hostId: 'd1',
    name: 'a chat',
    statusKind: null,
    statusDeclared: null,
    chatStatus: away(),
    status: 'active',
    lastUpdated: 1,
    lastSeq: 5,
    lastMessageSeq: 5,
    readSeq: 1,
    runningSince: null,
    pendingPermissions: [],
    ...over,
  }) as ChatRow;

describe('awaitsReply — the host is away', () => {
  it('keeps what the chat left before its host went', () => {
    expect(awaitsReply(row())).toBe(true);
    expect(awaitsReply(row({ chatStatus: away('host_restarting') }))).toBe(true);
    expect(awaitsReply(row({ readSeq: 5, statusKind: 'question', statusDeclared: true }))).toBe(
      true,
    );
    expect(awaitsReply(row({ readSeq: 5, statusKind: 'report' }))).toBe(true);
  });

  it('skips a chat that had nothing for the user', () => {
    expect(awaitsReply(row({ readSeq: 5 }))).toBe(false);
    expect(awaitsReply(row({ readSeq: 5, statusKind: 'question', statusDeclared: false }))).toBe(
      false,
    );
    expect(awaitsReply(row({ hidden: true }))).toBe(false);
  });

  it('skips a chat cut off mid-turn, with sub-agents out, or already answered', () => {
    expect(awaitsReply(row({ runningSince: 1 }))).toBe(false);
    expect(awaitsReply(row({ runningAgents: 1 }))).toBe(false);
    expect(awaitsReply(row({ chatStatus: away('queued_offline') }))).toBe(false);
  });

  it('keeps a card already shown when its host goes', () => {
    const read = row({ readSeq: 5 });
    expect(inboxQueue({ c1: read }, [], {}, new Set(['c1']))).toHaveLength(1);
  });
});

describe('inboxEmptyLines', () => {
  const NOW = 10 * 3_600_000;
  const host = (hostId: string, name: string, over: Partial<HostPresence> = {}): HostPresence => ({
    hostId,
    online: true,
    lastSeenAt: 0,
    host: null,
    registeredName: name,
    accounts: {},
    folders: null,
    ...over,
  });
  const lines = (...hosts: HostPresence[]): string[] =>
    inboxEmptyLines(Object.fromEntries(hosts.map((h) => [h.hostId, h])), NOW);

  it('says nothing is waiting only when every host can be heard from', () => {
    expect(lines(host('a', 'Server'), host('b', 'MacBook'))).toEqual(['Nothing waiting.']);
  });

  it('limits the claim to the hosts online, and names each that is away', () => {
    expect(
      lines(
        host('a', 'Server'),
        host('b', 'MacBook', { online: false, offlineAt: NOW - 3 * 3_600_000 }),
        host('c', 'Desk', { online: false, lastSeenAt: null }),
      ),
    ).toEqual([
      'Nothing waiting on hosts that are online.',
      'Desk is offline.',
      'MacBook is offline. Last seen 3h ago.',
    ]);
  });

  it('claims nothing with every host away', () => {
    expect(lines(host('b', 'MacBook', { online: false, lastSeenAt: NOW - 60_000 }))).toEqual([
      'MacBook is offline. Last seen 1m ago.',
    ]);
  });
});
