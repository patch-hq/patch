import { describe, expect, it } from 'vitest';
import type { WireEvent } from '../../src/index.js';
import { applyEvents, emptyRows, rowsOf } from '../../src/rows/index.js';
import { permission, user } from './events.js';
import { FACTS } from './harness.js';

const access = {
  request: 'jobs.create',
  group: 'patch',
  title: 'Create a hidden job',
  details: [],
};
const levels = [
  { level: 'chat', label: 'Let this chat control Patch', done: 'This chat can control Patch' },
];
const asked = { ...permission(2, 'r1', 'Patch') } as unknown as Record<string, unknown>;
(asked['request'] as Record<string, unknown>)['access'] = access;
(asked['request'] as Record<string, unknown>)['levels'] = levels;

const echo = (extra: Record<string, unknown>): WireEvent =>
  ({
    type: 'chat.permission_response',
    chatId: 'c1',
    requestId: 'r1',
    approve: true,
    ...extra,
  }) as WireEvent;
const line = (seq: number): WireEvent =>
  ({
    type: 'chat.message',
    chatId: 'c1',
    seq,
    role: 'system',
    content: '',
    line: {
      type: 'permission',
      requestId: 'r1',
      title: 'Create a hidden job',
      outcome: 'allowed',
      ran: 'yes',
      body: '[Permission] done',
    },
  }) as WireEvent;

const entries = (events: WireEvent[]) =>
  rowsOf(applyEvents(emptyRows(), events, FACTS).state).flatMap((r) =>
    r.kind === 'entry' && r.entry.kind !== 'message' ? [r.entry] : [],
  );

describe('a request and how it ended, as one entry', () => {
  it('keeps the card, its levels, and the level, time and reason it was settled with', () => {
    const [e, ...more] = entries([
      user(1),
      asked as unknown as WireEvent,
      echo({ approve: false, decision: 'deny', reason: 'no', at: 9 }),
    ]);
    expect(more).toEqual([]);
    expect(e).toMatchObject({
      permissionAccess: access,
      permissionLevels: levels,
      permissionResolved: 'deny',
      permissionReason: 'no',
      permissionAt: 9,
    });
    const [w] = entries([user(1), asked as unknown as WireEvent, echo({ level: 'chat', at: 10 })]);
    expect(w).toMatchObject({ permissionLevel: 'chat', permissionAt: 10 });
  });

  it('draws a withdrawn request with its cause', () => {
    const [e] = entries([
      user(1),
      asked as unknown as WireEvent,
      echo({ approve: false, withdrawn: true, cause: 'stopped', at: 5 }),
    ]);
    expect(e).toMatchObject({ permissionEnded: 'withdrawn', permissionCause: 'stopped' });
  });

  it('folds the Permission line into the request, never as a second entry', () => {
    const list = entries([user(1), asked as unknown as WireEvent, echo({ at: 9 }), line(4)]);
    expect(list).toHaveLength(1);
    expect(list[0]?.permissionLine?.body).toBe('[Permission] done');
  });
});
