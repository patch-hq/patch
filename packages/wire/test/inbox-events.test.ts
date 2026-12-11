// What goes through the host inbox (spec/01 § Host inbox) is a short, fixed list:
// the messages a person sends and the notice that replaces one that expired.
// Everything else a host is sent is a live request.

import { describe, expect, it } from 'vitest';
import {
  HOST_INBOX_EVENT_TYPES,
  MIN_HOST_PROTOCOL,
  MIN_SERVER_PROTOCOL,
  WIRE_PROTOCOL_VERSION,
  isInboxEvent,
  isOutboxEvent,
} from '../src/index.js';

describe('the host inbox', () => {
  it('carries what a person said or decided about a chat, and the expiry notice', () => {
    for (const type of [
      'chat.input',
      'chat.permission_response',
      'chat.fork_request',
      'chat.archive_request',
      'chat.pin_request',
      'chat.held_input_expired',
    ]) {
      expect(isInboxEvent({ type })).toBe(true);
    }
  });

  it('leaves live requests and controls out: a stale one would act on something no one is looking at', () => {
    for (const type of [
      'chat.stop_request',
      'chat.continue_request',
      'chat.unqueue_request',
      'patch.files.request',
      'patch.terminal.input',
    ]) {
      expect(isInboxEvent({ type })).toBe(false);
    }
  });

  it('is not the outbox: nothing the server sends a host is a transcript event of the host', () => {
    for (const type of HOST_INBOX_EVENT_TYPES) expect(isOutboxEvent({ type })).toBe(false);
  });

  it('is spoken by hosts and servers at the same minimum', () => {
    expect(WIRE_PROTOCOL_VERSION).toBeGreaterThanOrEqual(MIN_HOST_PROTOCOL);
    expect(WIRE_PROTOCOL_VERSION).toBeGreaterThanOrEqual(MIN_SERVER_PROTOCOL);
    expect(MIN_HOST_PROTOCOL).toBe(10);
  });
});
