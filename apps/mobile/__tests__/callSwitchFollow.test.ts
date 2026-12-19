// spec/07 § Switching a call's chat — the phone follows a call to the chat it moved to: always
// when it holds the call, otherwise only when it was showing the chat the call left.

import { describe, it, expect } from 'vitest';
import { followsSwitch } from '@patch/wire/call-bar';
import { trackSwitches } from '@patch/wire/call-model';
import { chatOfPath } from '../src/lib/callSwitchFollow';
import { callRecord } from './testUtils/calls';

describe('chatOfPath', () => {
  it('names the chat a screen shows', () => {
    expect(chatOfPath('/chats/abc')).toBe('abc');
    expect(chatOfPath('/chats/a%20b/files')).toBe('a b');
    expect(chatOfPath('/settings')).toBeNull();
  });
});

describe('followsSwitch', () => {
  const base = { holdsCall: false, viewing: 'a', from: 'a', typing: false };
  it('the device holding the call always follows, wherever it was', () => {
    expect(followsSwitch({ ...base, holdsCall: true, viewing: null })).toBe(true);
    expect(followsSwitch({ ...base, holdsCall: true, viewing: 'elsewhere' })).toBe(true);
  });
  it('another device follows only from the chat the call left', () => {
    expect(followsSwitch(base)).toBe(true);
    expect(followsSwitch({ ...base, viewing: 'elsewhere' })).toBe(false);
    expect(followsSwitch({ ...base, viewing: null })).toBe(false);
  });
  it('nobody is moved off a chat they are typing in', () => {
    expect(followsSwitch({ ...base, holdsCall: true, typing: true })).toBe(false);
    expect(followsSwitch({ ...base, typing: true })).toBe(false);
  });
});

describe('trackSwitches', () => {
  it('reports a call whose chat changed, not one first seen or ended', () => {
    const known = new Map<string, string>();
    const set = (chatId: string, state: 'live' | 'ended' = 'live') => ({
      calls: { c: callRecord(chatId, { callId: 'c', state }) },
      ended: {},
    });
    expect(trackSwitches(known, set('a'))).toEqual([]);
    expect(trackSwitches(known, set('b'))).toMatchObject([{ callId: 'c', from: 'a', to: 'b' }]);
    expect(trackSwitches(known, set('b'))).toEqual([]);
    expect(trackSwitches(known, set('c', 'ended'))).toEqual([]);
    expect(known.size).toBe(0);
  });
});
