import { describe, expect, it } from 'vitest';
import {
  chatStatusLabel,
  hostBanner,
  hostWasOfflineLine,
  parseHostWasOfflineLine,
  notSentLine,
  HELD_INPUT_MAX_AGE_MS,
} from '../src/index.js';

const clock = (ms: number) => `t${ms}`;

describe('chatStatusLabel', () => {
  it('names each away and undelivered state in the same words everywhere', () => {
    expect(chatStatusLabel({ state: 'host_offline' }, 'Mac')).toEqual({
      kind: 'offline',
      text: 'Mac is offline',
    });
    expect(chatStatusLabel({ state: 'host_restarting' }, 'Mac')?.text).toBe('Mac is updating');
    expect(chatStatusLabel({ state: 'queued_offline' }, 'Mac')?.text).toBe('Waiting');
    expect(chatStatusLabel({ state: 'interrupted' }, 'Mac')?.text).toBe('Interrupted');
    expect(chatStatusLabel({ state: 'failed', reason: 'auth' }, 'Mac')?.text).toBe('Failed');
    expect(chatStatusLabel({ state: 'failed', reason: 'held_message_expired' }, 'Mac')).toEqual({
      kind: 'not_sent',
      text: 'Not sent',
    });
  });
  it('has nothing to say for idle or running', () => {
    expect(chatStatusLabel({ state: 'idle' }, 'Mac')).toBeNull();
    expect(chatStatusLabel({ state: 'running' }, 'Mac')).toBeNull();
    expect(chatStatusLabel(undefined, 'Mac')).toBeNull();
  });
});

describe('host banner and lines', () => {
  it('banners name the host', () => {
    expect(hostBanner({ state: 'host_offline', since: 5 }, 'Mac', clock)).toEqual({
      kind: 'offline',
      title: 'Mac is offline',
      detail: 'Last seen t5',
    });
    expect(hostBanner({ state: 'host_restarting', since: 5 }, 'Mac', clock)?.detail).toBe(
      'Back in about a minute',
    );
    expect(hostBanner({ state: 'running', since: 5 }, 'Mac', clock)).toBeNull();
  });
  it('keeps the banner while a message is held and the host is still away', () => {
    expect(
      hostBanner(
        { state: 'queued_offline', since: 9, away: 'offline', awaySince: 5 },
        'Mac',
        clock,
      ),
    ).toEqual({ kind: 'offline', title: 'Mac is offline', detail: 'Last seen t5' });
    expect(
      hostBanner({ state: 'queued_offline', since: 9, away: 'restarting' }, 'Mac', clock)?.title,
    ).toBe('Mac is updating');
    expect(hostBanner({ state: 'queued_offline', since: 9 }, 'Mac', clock)).toBeNull();
  });
  it('derives the not-sent duration from the hold limit', () => {
    expect(HELD_INPUT_MAX_AGE_MS).toBe(7 * 86_400_000);
    expect(notSentLine('Mac')).toBe('Not sent: Mac offline 7 days');
  });
  it('parses the record line back into the host and the span', () => {
    expect(parseHostWasOfflineLine('Mac was offline 16:41 to 17:02')).toEqual({
      hostName: 'Mac',
      span: '16:41 to 17:02',
    });
    expect(parseHostWasOfflineLine('Turn interrupted by restart')).toBeNull();
  });
  it('words the record line', () => {
    expect(hostWasOfflineLine('Mac', 1, 2, clock)).toBe('Mac was offline t1 to t2');
  });
});
