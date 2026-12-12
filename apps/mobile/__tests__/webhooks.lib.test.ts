import { describe, it, expect } from 'vitest';
import {
  count,
  groupNames,
  inGroup,
  oneLine,
  prettyBody,
  senderName,
  targetWords,
  whenLabel,
} from '../src/lib/webhooks';

const groups = [
  { id: 'g1', name: 'Personal messages' },
  { id: 'g2', name: 'All messages' },
];

describe('webhooks lib', () => {
  it('names the groups a webhook is in, skipping one that no longer exists', () => {
    expect(groupNames({ groups: ['g1', 'g2'] }, groups)).toBe('Personal messages, All messages');
    expect(groupNames({ groups: ['g1', 'gone'] }, groups)).toBe('Personal messages');
    expect(groupNames({}, groups)).toBe('');
  });

  it('narrows to a group, or shows every webhook', () => {
    const a = [{ groups: ['g1'] }, { groups: ['g2'] }, {}];
    expect(inGroup(a, null)).toHaveLength(3);
    expect(inGroup(a, 'g1')).toEqual([{ groups: ['g1'] }]);
  });

  it('shows a body on one line, and as JSON when it is JSON', () => {
    expect(oneLine('{\n  "a": 1,\n  "b": 2\n}')).toBe('{ "a": 1, "b": 2 }');
    expect(prettyBody('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyBody('not json')).toBe('not json');
  });

  it('says the sender a webhook is checked as', () => {
    expect(senderName({ preset: 'github', check: { type: 'none' } })).toBe('GitHub');
    expect(senderName({ check: { type: 'none' } })).toBe('None');
    expect(
      senderName({
        check: {
          type: 'token',
          from: { in: 'header', name: 'Authorization' },
          prefix: 'Bearer ',
        },
      }),
    ).toBe('Bearer token');
    expect(
      senderName({ check: { type: 'token', from: { in: 'header', name: 'x-webhook-secret' } } }),
    ).toBe('Other');
    expect(
      senderName({
        check: { type: 'signature', header: 'x', hash: 'sha256', encoding: 'hex' } as never,
      }),
    ).toBe('Other');
  });

  it('shows the clock for today and the date before', () => {
    const now = new Date(2026, 11, 12, 12, 0).getTime();
    expect(whenLabel(new Date(2026, 11, 12, 10, 42).getTime(), now)).toBe('10:42');
    expect(whenLabel(new Date(2026, 11, 10, 9, 5).getTime(), now)).toBe('10 Dec 09:05');
    expect(typeof whenLabel(Date.now())).toBe('string');
  });

  it('counts and words a target', () => {
    expect(count(1234)).toBe('1,234');
    expect(targetWords('Phone', 'webhook')).toBe('Phone webhook');
    expect(targetWords('Mine', 'group')).toBe('Mine webhooks');
  });
});
