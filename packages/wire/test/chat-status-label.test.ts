import { describe, expect, it } from 'vitest';
import {
  chatStatusLabel,
  hostBanner,
  isHostAway,
  lastSeenPhrase,
  STATUS_LINE_WORDS,
} from '../src/index.js';

const clock = (ms: number) => `t${ms}`;

describe('chatStatusLabel', () => {
  it('names each away and undelivered state in the same words everywhere', () => {
    const hostName = 'Mac';
    expect(
      chatStatusLabel({ state: 'host_offline', since: 0, away: 'offline', awaySince: 1, hostName }),
    ).toEqual({
      kind: 'offline',
      text: 'Mac is offline',
    });
    expect(
      chatStatusLabel({
        state: 'host_restarting',
        since: 0,
        away: 'restarting',
        awaySince: 1,
        hostName,
      })?.text,
    ).toBe('Updating');
    expect(chatStatusLabel({ state: 'queued_offline', since: 0 })?.text).toBe('Waiting');
    expect(chatStatusLabel({ state: 'failed', since: 0, reason: 'auth' })?.text).toBe('Failed');
    expect(chatStatusLabel({ state: 'failed', since: 0, reason: 'held_message_expired' })).toEqual({
      kind: 'not_sent',
      text: 'Not sent',
    });
  });
  it('says an away host the same with or without a message held for it', () => {
    const held = { state: 'queued_offline' as const, since: 0, awaySince: 1, hostName: 'Mac' };
    expect(chatStatusLabel({ ...held, away: 'restarting' })).toEqual({
      kind: 'updating',
      text: 'Updating',
    });
    expect(chatStatusLabel({ ...held, away: 'offline' })).toEqual({
      kind: 'offline',
      text: 'Mac is offline',
    });
  });
  it('has nothing to say for idle or running', () => {
    expect(chatStatusLabel({ state: 'idle', since: 0 })).toBeNull();
    expect(chatStatusLabel({ state: 'running', since: 0 })).toBeNull();
    expect(chatStatusLabel(undefined)).toBeNull();
  });
});

describe('host banner and lines', () => {
  it('reads one field for whether the host is away', () => {
    expect(
      isHostAway({
        state: 'host_offline',
        since: 0,
        away: 'offline',
        awaySince: 1,
        hostName: 'Mac',
      }),
    ).toBe(true);
    expect(isHostAway({ state: 'idle', since: 0 })).toBe(false);
    expect(isHostAway(undefined)).toBe(false);
  });
  it('banners name the host', () => {
    expect(
      hostBanner(
        { state: 'host_offline', since: 0, away: 'offline', awaySince: 5, hostName: 'Mac' },
        clock,
      ),
    ).toEqual({
      kind: 'offline',
      title: 'Mac is offline',
      detail: 'Last seen t5',
    });
    expect(
      hostBanner(
        { state: 'host_restarting', since: 0, away: 'restarting', awaySince: 5, hostName: 'Mac' },
        clock,
      )?.detail,
    ).toBe('Back in about a minute');
    expect(hostBanner({ state: 'idle', since: 0 }, clock)).toBeNull();
  });
});

describe('status line words', () => {
  it('is one fixed wording, with no version or estimate', () => {
    expect(STATUS_LINE_WORDS).toEqual({
      offline: 'Offline',
      updating: 'Updating',
      cantReach: 'Can’t reach Patch',
    });
    expect(lastSeenPhrase('16:41')).toBe('Last seen 16:41');
  });
});
