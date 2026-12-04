import { describe, expect, it } from 'vitest';
import { chatStatusLabel, hostBanner, hostOfflineSpan, isHostAway } from '../src/index.js';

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
    ).toBe('Mac is updating');
    expect(chatStatusLabel({ state: 'queued_offline', since: 0 })?.text).toBe('Waiting');
    expect(chatStatusLabel({ state: 'interrupted', since: 0 })?.text).toBe('Interrupted');
    expect(chatStatusLabel({ state: 'failed', since: 0, reason: 'auth' })?.text).toBe('Failed');
    expect(chatStatusLabel({ state: 'failed', since: 0, reason: 'held_message_expired' })).toEqual({
      kind: 'not_sent',
      text: 'Not sent',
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
  it('reads the record line from its typed field, and from the text form older records hold', () => {
    expect(hostOfflineSpan({ hostOffline: { hostName: 'Mac', from: 1, to: 2 } }, clock)).toEqual({
      hostName: 'Mac',
      from: 't1',
      to: 't2',
    });
    expect(hostOfflineSpan({ content: 'Mac was offline 16:41 to 17:02' }, clock)).toEqual({
      hostName: 'Mac',
      from: '16:41',
      to: '17:02',
    });
    expect(hostOfflineSpan({ content: 'Turn interrupted by restart' }, clock)).toBeNull();
  });
});
