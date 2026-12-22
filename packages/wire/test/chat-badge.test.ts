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

  it('holds back done while an open goal is still being pursued, until it needs you', () => {
    const idle = { ...unread, chatStatus: status('idle') };
    for (const phase of ['working', 'waiting', 'paused'] as const) {
      expect(deriveBadge({ ...idle, goalSet: { phase } })).not.toBe('done');
    }
    expect(deriveBadge({ ...idle, goalSet: { phase: 'working' }, pendingWake: {} })).toBe(
      'monitoring',
    );
    for (const phase of ['needs_you', 'met', 'impossible'] as const) {
      expect(deriveBadge({ ...idle, goalSet: { phase } })).toBe('done');
    }
    expect(deriveBadge({ ...idle, goalSet: null })).toBe('done');
    expect(
      deriveBadge({ ...unread, chatStatus: status('failed'), goalSet: { phase: 'working' } }),
    ).toBe('errored');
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
      agents: 'muted',
      background: 'muted',
      monitoring: 'muted',
      read: 'muted',
    };
    expect(BADGE_TONE).toEqual(tones);
  });
});
