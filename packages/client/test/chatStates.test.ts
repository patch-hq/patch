// Filtering the chat list by state, and the errored badge that made it possible
// (lib/chatGroups.ts, stores/types.ts).
//
// The bug being fixed: a chat whose turn died read as FINISHED. `deriveBadge`
// had no errored case, so a failed chat fell through to `done`/`read` and looked
// identical in the sidebar to one that had succeeded — which is how a run of
// chats sat there with "You've hit your monthly spend limit" as their last word
// and nobody noticed.

import { describe, expect, it } from 'vitest';
import { deriveBadge } from '@patch/wire';
import { type ChatRow, groupByStatus, matchesStateFilter } from '../src/index.js';

function row(over: Partial<ChatRow> = {}): ChatRow {
  return {
    chatId: 'c1',
    hostId: 'd1',
    name: 'a chat',
    preview: null,
    goalSet: null,
    reminder: null,
    statusSummary: null,
    statusKind: null,
    statusDeclared: null,
    todos: [],
    folder: '/w',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    snoozedUntil: null,
    archivedAt: null,
    lastUpdated: 1,
    lastSeq: 1,
    lastMessageSeq: 1,
    readSeq: 1,
    pendingPermissions: [],
    model: null,
    ...(over as Partial<ChatRow>),
  } as ChatRow;
}

describe('deriveBadge — a failed chat is not a finished one', () => {
  it('badges an errored ACTIVITY as errored', () => {
    expect(deriveBadge(row({ chatStatus: { state: 'failed', since: 0 } }))).toBe('errored');
  });

  it('a lifecycle errored flag alone is not a failure: only the server status is', () => {
    expect(deriveBadge(row({ status: 'errored' }))).toBe('read');
  });

  it('still puts a pending decision first — that is answerable right now', () => {
    expect(
      deriveBadge(
        row({
          chatStatus: { state: 'waiting_for_user', since: 0 },
          pendingPermissions: [{ requestId: 'r', tool: 'Bash', description: undefined, args: {} }],
        }),
      ),
    ).toBe('permission');
  });

  it('does not badge a healthy chat as errored', () => {
    expect(deriveBadge(row({ chatStatus: { state: 'running', since: 0 } }))).toBe('working');
    expect(deriveBadge(row({ lastSeq: 5, lastMessageSeq: 5, readSeq: 1 }))).toBe('done');
    expect(deriveBadge(row())).toBe('read');
  });
});

describe('matchesStateFilter', () => {
  it('`all` filters nothing', () => {
    for (const r of [
      row(),
      row({ chatStatus: { state: 'failed', since: 0 } }),
      row({ chatStatus: { state: 'running', since: 0 } }),
    ]) {
      expect(matchesStateFilter(r, 'all')).toBe(true);
    }
  });

  it('`failed` shows only failures', () => {
    expect(matchesStateFilter(row({ chatStatus: { state: 'failed', since: 0 } }), 'failed')).toBe(
      true,
    );
    expect(matchesStateFilter(row({ chatStatus: { state: 'failed', since: 0 } }), 'failed')).toBe(
      true,
    );
    expect(matchesStateFilter(row({ chatStatus: { state: 'running', since: 0 } }), 'failed')).toBe(
      false,
    );
    expect(matchesStateFilter(row(), 'failed')).toBe(false);
  });

  it('`working` shows only running chats', () => {
    expect(matchesStateFilter(row({ chatStatus: { state: 'running', since: 0 } }), 'working')).toBe(
      true,
    );
    expect(matchesStateFilter(row({ chatStatus: { state: 'failed', since: 0 } }), 'working')).toBe(
      false,
    );
  });

  it('`waiting` covers a permission prompt AND an agent stopped on a question', () => {
    expect(
      matchesStateFilter(row({ chatStatus: { state: 'waiting_for_user', since: 0 } }), 'waiting'),
    ).toBe(true);
    // A declared question is waiting because the server says so, not because
    // the surface reads the row's statusKind.
    expect(
      matchesStateFilter(
        row({
          statusKind: 'question',
          statusDeclared: true,
          chatStatus: { state: 'waiting_for_user', since: 0 },
        }),
        'waiting',
      ),
    ).toBe(true);
    expect(
      matchesStateFilter(row({ statusKind: 'question', statusDeclared: true }), 'waiting'),
    ).toBe(false);
    expect(matchesStateFilter(row({ chatStatus: { state: 'running', since: 0 } }), 'waiting')).toBe(
      false,
    );
  });

  it('`waiting` excludes a GENERATED question guess — only a declared one counts', () => {
    expect(
      matchesStateFilter(row({ statusKind: 'question', statusDeclared: false }), 'waiting'),
    ).toBe(false);
    expect(
      matchesStateFilter(row({ statusKind: 'question', statusDeclared: null }), 'waiting'),
    ).toBe(false);
  });

  it('`done` never includes a failure — the whole point of the filter', () => {
    expect(matchesStateFilter(row({ lastSeq: 5, lastMessageSeq: 5, readSeq: 1 }), 'done')).toBe(
      true,
    );
    expect(matchesStateFilter(row(), 'done')).toBe(true);
    expect(matchesStateFilter(row({ chatStatus: { state: 'failed', since: 0 } }), 'done')).toBe(
      false,
    );
  });

  it('agrees with the badge the row itself shows, for every filter', () => {
    // What you filter for and what you see must never disagree.
    const rows = [
      row({ chatStatus: { state: 'failed', since: 0 } }),
      row({ chatStatus: { state: 'running', since: 0 } }),
      row({ chatStatus: { state: 'waiting_for_user', since: 0 } }),
      row({ lastSeq: 5, lastMessageSeq: 5, readSeq: 1 }),
      row(),
    ];
    for (const r of rows) {
      const shown = deriveBadge(r);
      const filters = (['failed', 'working', 'waiting', 'done'] as const).filter((f) =>
        matchesStateFilter(r, f),
      );
      // Waiting rows are the one overlap: they also count as Ready.
      const expected = shown === 'permission' ? 2 : 1;
      expect(filters.length, `${shown} must match ${expected} state filter(s)`).toBe(expected);
    }
  });

  it('`done` (Ready) includes chats waiting on the user', () => {
    expect(
      matchesStateFilter(row({ chatStatus: { state: 'waiting_for_user', since: 0 } }), 'done'),
    ).toBe(true);
  });

  it('`done` (Ready) keeps a pinned chat in any state; the other filters do not', () => {
    for (const state of ['running', 'failed'] as const) {
      const pinned = row({ pinned: true, chatStatus: { state, since: 0 } });
      expect(matchesStateFilter(pinned, 'done')).toBe(true);
      expect(matchesStateFilter({ ...pinned, pinned: false }, 'done')).toBe(false);
      expect(matchesStateFilter(pinned, 'waiting')).toBe(false);
    }
  });
});

describe('a chat the server has not given a status yet', () => {
  it('is in no state filter: the surface assumes nothing', () => {
    const fresh = row({
      chatStatus: undefined,
      lastSeq: 0,
      lastMessageSeq: 0,
      readSeq: 0,
      lastUpdated: 0,
    });
    expect(matchesStateFilter(fresh, 'done')).toBe(false);
    expect(matchesStateFilter(fresh, 'working')).toBe(false);
    expect(matchesStateFilter(fresh, 'all')).toBe(true);
  });
});

describe('background work and the Ready view', () => {
  it('puts a chat with only background commands in Ready, not Working', () => {
    const r = row({ backgroundTasks: 2, runningAgents: 0 });
    expect(matchesStateFilter(r, 'done')).toBe(true);
    expect(matchesStateFilter(r, 'working')).toBe(false);
  });

  it('keeps a chat with a sub-agent running in Working, not Ready', () => {
    const r = row({ backgroundTasks: 2, runningAgents: 1 });
    expect(matchesStateFilter(r, 'done')).toBe(false);
    expect(matchesStateFilter(r, 'working')).toBe(true);
  });

  it('keeps an unread chat with a sub-agent running out of Ready', () => {
    const r = row({ runningAgents: 1, lastMessageSeq: 5, readSeq: 1 });
    expect(matchesStateFilter(r, 'done')).toBe(false);
    expect(matchesStateFilter(r, 'working')).toBe(true);
    expect(groupByStatus([r])[0]!.key).toBe('status:working');
  });

  it('treats an unknown agent count as before: Working, not Ready', () => {
    for (const runningAgents of [null, undefined]) {
      const r = row({ backgroundTasks: 1, runningAgents });
      expect(matchesStateFilter(r, 'done')).toBe(false);
      expect(matchesStateFilter(r, 'working')).toBe(true);
    }
  });
});

describe('deriveBadge — a host state beats the unread dot', () => {
  const unread = { lastSeq: 5, lastMessageSeq: 5, readSeq: 1 };
  it.each(['host_offline', 'host_restarting', 'queued_offline'])('%s outranks unread', (state) => {
    expect(
      deriveBadge(
        row({
          ...unread,
          chatStatus: { state, since: 0, away: 'offline', awaySince: 1, hostName: 'Mac' },
        }),
      ),
    ).toBe('away');
  });
  it('an idle chat with unread output is still done', () => {
    expect(deriveBadge(row(unread))).toBe('done');
  });
});

describe('groupByStatus', () => {
  it('puts each chat in one bucket by state, in the order the rows arrived, and drops empty buckets', () => {
    const failed = row({ chatId: 'f', chatStatus: { state: 'failed', since: 0 } });
    const waiting = row({ chatId: 'w', chatStatus: { state: 'waiting_for_user', since: 0 } });
    const working = row({ chatId: 'k', chatStatus: { state: 'running', since: 0 } });
    const ready = row({ chatId: 'r', lastSeq: 5, lastMessageSeq: 5, readSeq: 1 });
    const done = row({ chatId: 'd' });
    const groups = groupByStatus([done, ready, working, waiting, failed, row({ chatId: 'd2' })]);
    expect(groups.map((g) => [g.key, g.rows.map((r) => r.chatId)])).toEqual([
      ['status:failed', ['f']],
      ['status:waiting', ['w']],
      ['status:ready', ['r']],
      ['status:working', ['k']],
      ['status:done', ['d', 'd2']],
    ]);
    expect(groupByStatus([])).toEqual([]);
  });
});

describe('an open goal that does not need the user', () => {
  const goal = { goalSet: { phase: 'working' } as ChatRow['goalSet'] };
  const goalRow = (over: Partial<ChatRow> = {}): ChatRow => row({ ...goal, ...over });

  it('is Working, unread or read, and is not Ready', () => {
    const unread = goalRow({ lastSeq: 5, lastMessageSeq: 5, readSeq: 1 });
    expect(matchesStateFilter(unread, 'working')).toBe(true);
    expect(matchesStateFilter(unread, 'done')).toBe(false);
    expect(matchesStateFilter(goalRow(), 'working')).toBe(true);
    expect(groupByStatus([unread, goalRow({ chatId: 'g2' })]).map((g) => g.key)).toEqual([
      'status:working',
    ]);
  });

  it('still shows as Waiting on you or Failed when it is', () => {
    const waiting = goalRow({ chatStatus: { state: 'waiting_for_user', since: 0 } });
    const failed = goalRow({ chatStatus: { state: 'failed', since: 0 } });
    expect(matchesStateFilter(waiting, 'waiting')).toBe(true);
    expect(matchesStateFilter(waiting, 'working')).toBe(false);
    expect(matchesStateFilter(failed, 'failed')).toBe(true);
  });
});
