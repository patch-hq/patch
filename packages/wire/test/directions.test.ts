// Who may send each frame type, and where it goes (EVENT_DIRECTIONS).

import { describe, expect, it } from 'vitest';
import {
  EVENT_DIRECTIONS,
  HOST_INBOX_EVENT_TYPES,
  VOICE_APP_ALLOWED,
  hostIdNamesSender,
  relayedToSurfaces,
  sentBy,
  sentTo,
  type WireDirection,
  type WireEventType,
} from '../src/index.js';

describe('wire directions', () => {
  it('is a compile error to leave a type without a direction', () => {
    const { hello: _hello, ...withoutHello } = EVENT_DIRECTIONS;
    // @ts-expect-error `hello` has no direction
    const incomplete: Record<WireEventType, WireDirection> = withoutHello;
    expect(incomplete).not.toHaveProperty('hello');
  });

  it('lets only the server sign a surface in or out', () => {
    for (const type of ['auth.ok', 'auth.revoked', 'auth.expired', 'feed.reset'] as const) {
      expect(sentBy('host', type), type).toBe(false);
      expect(sentBy('surface', type), type).toBe(false);
      expect(sentTo('surface', type), type).toBe(true);
    }
  });

  it('relays a host frame to surfaces only when its type says so', () => {
    expect(relayedToSurfaces('chat.message')).toBe(true);
    expect(relayedToSurfaces('host.host')).toBe(true);
    // Sent by hosts, and ended at the server.
    for (const type of ['host.chat_facts', 'settings.secret_update', 'call.record'] as const) {
      expect(sentBy('host', type), type).toBe(true);
      expect(relayedToSurfaces(type), type).toBe(false);
    }
  });

  it('lets a host name another host only as the target of a spawn', () => {
    const targets = (Object.keys(EVENT_DIRECTIONS) as WireEventType[]).filter(
      (type) => !hostIdNamesSender(type),
    );
    expect(targets).toEqual(['patch.spawn']);
  });

  it('lets a surface send everything the voice-only app may send', () => {
    for (const type of VOICE_APP_ALLOWED.frames)
      expect(sentBy('surface', type as WireEventType), type).toBe(true);
  });

  it('sends a host everything its inbox carries', () => {
    for (const type of HOST_INBOX_EVENT_TYPES)
      expect(sentTo('host', type as WireEventType), type).toBe(true);
  });
});
