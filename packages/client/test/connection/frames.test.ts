import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFrameReader, olderServerProtocol } from '../../src/connection/frames.js';
import { harness } from './support.js';

let reader = createFrameReader();
beforeEach(() => {
  reader = createFrameReader();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  harness();
});
afterEach(() => vi.restoreAllMocks());

describe('reading a frame', () => {
  it('decodes a frame', () => {
    expect(reader.read('{"type":"memories.changed"}', undefined)).toEqual({
      type: 'memories.changed',
    });
  });

  it('says once that an event type from a newer sender is ignored, and returns nothing to route', () => {
    expect(reader.read('{"type":"made.up.type"}', undefined)).toBeNull();
    expect(reader.read('{"type":"made.up.type"}', undefined)).toBeNull();
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      '[patch] wire: ignoring unknown type made.up.type — this surface is behind the host',
    );
  });

  it('says once that a field or value from a newer sender is ignored, and still routes the frame', () => {
    const frame = '{"type":"memories.changed","newField":1}';
    expect(reader.read(frame, undefined)).toMatchObject({ type: 'memories.changed' });
    reader.read(frame, undefined);
    expect(
      vi.mocked(console.warn).mock.calls.filter(([m]) => String(m).includes('field')).length,
    ).toBe(1);
  });

  it('says once that a value from a newer sender is ignored, and still routes the frame', () => {
    const frame =
      '{"type":"chat.error","chatId":"c","seq":-1,"error":{"code":"a_code_from_the_future","message":"m"}}';
    expect(reader.read(frame, undefined)).toMatchObject({ type: 'chat.error' });
    reader.read(frame, undefined);
    expect(
      vi.mocked(console.warn).mock.calls.filter(([m]) => String(m).includes('value')).length,
    ).toBe(1);
  });

  it('says again on another connection’s reader', () => {
    reader.read('{"type":"made.up.type"}', undefined);
    createFrameReader().read('{"type":"made.up.type"}', undefined);
    expect(console.warn).toHaveBeenCalledTimes(2);
  });
});

describe('a frame that cannot be read at all', () => {
  it('is logged every time, handed to the surface once per type, and toasted when the surface says so', () => {
    const h = harness();
    expect(reader.read('{"type":"memories.changed","unread":', '1.2.3')).toBeNull();
    expect(reader.read('{"type":"chat.state"}', '1.2.3')).toBeNull();
    expect(reader.read('{"type":"chat.state"}', '1.2.3')).toBeNull();
    expect(console.error).toHaveBeenCalledTimes(3);
    expect(h.platform.clientUpdate.unreadable).toHaveBeenCalledTimes(2);
    expect(h.platform.clientUpdate.unreadable).toHaveBeenCalledWith(
      expect.any(Error),
      'chat.state',
      '1.2.3',
    );
    expect(h.platform.report.error).toHaveBeenCalledTimes(2);
  });

  it('names the shapes it could not tell apart', () => {
    const h = harness();
    reader.read('not json', undefined);
    reader.read('{"type":"chat.state"}', undefined);
    const types = vi.mocked(h.platform.clientUpdate.unreadable).mock.calls.map(([, type]) => type);
    expect(types).toEqual(['<invalid JSON>', 'chat.state']);
  });

  it('stays quiet when the surface has already acted and wants no toast', () => {
    const h = harness();
    vi.mocked(h.platform.clientUpdate.unreadable).mockReturnValue(null);
    reader.read('{"type":"chat.state"}', undefined);
    expect(h.platform.report.error).not.toHaveBeenCalled();
  });
});

describe('spotting an older server', () => {
  it('reads only an auth.ok that states an old protocol', () => {
    expect(olderServerProtocol('{"type":"chat.state"}')).toBeNull();
    expect(olderServerProtocol('{"type":"memories.changed","k":"auth.ok"}')).toBeNull();
    expect(olderServerProtocol('{"type":"auth.ok"}')).toBe(0);
  });
});
