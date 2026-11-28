import { describe, expect, it } from 'vitest';
import { decode, encode } from '../src/codec.js';
import { WireDecodeError } from '../src/errors.js';
import type { PhoneControlEvent } from '../src/events.js';

describe('phone.control', () => {
  it.each<PhoneControlEvent['command']>([
    { kind: 'media', action: 'toggle' },
    { kind: 'podcast', url: 'https://example.com/ep/1' },
    { kind: 'install', apkUrl: 'https://example.com/a.apk', label: 'My app' },
  ])('round-trips %j', (command) => {
    const ev: PhoneControlEvent = { type: 'phone.control', chatId: 'c1', command };
    expect(decode(encode(ev))).toEqual(ev);
  });

  it('rejects an unknown media action', () => {
    const bad = JSON.stringify({
      type: 'phone.control',
      chatId: 'c1',
      command: { kind: 'media', action: 'explode' },
    });
    expect(() => decode(bad)).toThrow(WireDecodeError);
  });
});
