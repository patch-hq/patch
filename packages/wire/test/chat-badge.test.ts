import { describe, expect, it } from 'vitest';
import {
  BADGE_TONE,
  deriveBadge,
  isUnread,
  type BadgeRow,
  type DisplayBadge,
} from '../src/index.js';

const status = (state: string, extra: Record<string, unknown> = {}) =>
  ({ state, since: 0, ...extra }) as BadgeRow['chatStatus'];
const unread: BadgeRow = { lastMessageSeq: 5, readSeq: 4 };

describe('isUnread', () => {
  it('compares the newest agent message with the account read mark', () => {
    expect(isUnread({ lastMessageSeq: 5, readSeq: 4 })).toBe(true);
    expect(isUnread({ lastMessageSeq: 5, readSeq: 5 })).toBe(false);
    expect(isUnread({ lastMessageSeq: 0, readSeq: -1 })).toBe(true);
  });

  it('is false with no agent message or no mark', () => {
    expect(isUnread({ readSeq: -1 })).toBe(false);
    expect(isUnread({ lastMessageSeq: 3 })).toBe(false);
  });
});

describe('deriveBadge', () => {
  it('lets the server status outrank an unread mark', () => {
    expect(deriveBadge({ ...unread, chatStatus: status('waiting_for_user') })).toBe('permission');
    expect(deriveBadge({ ...unread, chatStatus: status('failed') })).toBe('errored');
    expect(deriveBadge({ ...unread, chatStatus: status('waiting_for_sign_in') })).toBe('signin');
    expect(deriveBadge({ ...unread, chatStatus: status('running') })).toBe('working');
    expect(
      deriveBadge({
        ...unread,
        chatStatus: status('host_offline', { away: 'offline', awaySince: 1, hostName: 'Mac' }),
      }),
    ).toBe('away');
  });

  it('shows done for an unread idle chat, above the quiet states', () => {
    const quiet = { runningAgents: 0, backgroundTasks: 1, pendingWake: {} };
    expect(deriveBadge({ ...unread, ...quiet, chatStatus: status('idle') })).toBe('done');
    expect(deriveBadge({ ...unread, chatStatus: status('paused') })).toBe('done');
  });

  it('shows working for an open goal that does not need the user, read or unread', () => {
    const idle = { ...unread, chatStatus: status('idle') };
    for (const phase of ['working', 'check_failed'] as const) {
      expect(deriveBadge({ ...idle, goalSet: { phase } })).toBe('working');
      expect(deriveBadge({ ...idle, readSeq: 5, goalSet: { phase } })).toBe('working');
    }
    expect(deriveBadge({ ...idle, goalSet: { phase: 'working' }, pendingWake: {} })).toBe(
      'working',
    );
    expect(
      deriveBadge({ ...idle, chatStatus: status('paused'), goalSet: { phase: 'working' } }),
    ).toBe('working');
  });

  it('shows waiting for a goal that waits on something, and working again while a turn runs', () => {
    const waiting = { ...unread, goalSet: { phase: 'waiting' as const } };
    expect(deriveBadge({ ...waiting, chatStatus: status('idle') })).toBe('waiting');
    expect(deriveBadge({ ...waiting, readSeq: 5, chatStatus: status('idle') })).toBe('waiting');
    expect(deriveBadge({ ...waiting, pendingWake: {}, chatStatus: status('idle') })).toBe(
      'waiting',
    );
    expect(deriveBadge({ ...waiting, chatStatus: status('running') })).toBe('working');
    expect(deriveBadge({ ...waiting, chatStatus: status('waiting_for_user') })).toBe('permission');
  });

  it('leaves a complete goal, and no goal, to the ordinary badges', () => {
    const idle = { ...unread, chatStatus: status('idle') };
    expect(deriveBadge({ ...idle, goalSet: { phase: 'complete' } })).toBe('done');
    expect(deriveBadge({ ...idle, goalSet: null })).toBe('done');
  });

  it('lets what needs the user, a failure, sign-in or an away host outrank an open goal', () => {
    const goal = { ...unread, goalSet: { phase: 'working' as const } };
    expect(deriveBadge({ ...goal, chatStatus: status('waiting_for_user') })).toBe('permission');
    expect(deriveBadge({ ...goal, chatStatus: status('failed') })).toBe('errored');
    expect(deriveBadge({ ...goal, chatStatus: status('waiting_for_sign_in') })).toBe('signin');
    expect(
      deriveBadge({
        ...goal,
        chatStatus: status('host_offline', { away: 'offline', awaySince: 1, hostName: 'Mac' }),
      }),
    ).toBe('away');
  });

  it('keeps an unread chat with sub-agents running on agents, not done', () => {
    expect(deriveBadge({ ...unread, runningAgents: 1, chatStatus: status('idle') })).toBe('agents');
  });

  it('shows the quiet states once read, agents above background above monitoring', () => {
    const read: BadgeRow = { lastMessageSeq: 5, readSeq: 5, chatStatus: status('idle') };
    expect(deriveBadge({ ...read, chatStatus: status('paused') })).toBe('paused');
    expect(deriveBadge({ ...read, runningAgents: 1, backgroundTasks: 1, pendingWake: {} })).toBe(
      'agents',
    );
    expect(deriveBadge({ ...read, runningAgents: 0, backgroundTasks: 1, pendingWake: {} })).toBe(
      'background',
    );
    expect(deriveBadge({ ...read, backgroundTasks: null, pendingWake: {} })).toBe('monitoring');
    expect(deriveBadge(read)).toBe('read');
  });
});

describe('BADGE_TONE', () => {
  it('draws working orange, permission and sign-in indigo, done accent, failed danger, the rest muted', () => {
    const tones: Record<DisplayBadge, string> = {
      working: 'working',
      permission: 'permission',
      signin: 'permission',
      done: 'accent',
      errored: 'danger',
      away: 'muted',
      paused: 'muted',
      waiting: 'muted',
      agents: 'muted',
      background: 'muted',
      monitoring: 'muted',
      read: 'muted',
    };
    expect(BADGE_TONE).toEqual(tones);
  });
});
