// Every hello schema refusal closes with the one "client too old, update" code,
// and the log hears of a refused client once a minute, not on every redial.

import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import pino from 'pino';
import type WebSocket from 'ws';
import { CLOSE_CLIENT_TOO_OLD, CLIENT_TOO_OLD_REASON } from '@patch/wire';
import { Registry } from '../src/registry.js';
import { PresenceTracker } from '../src/presence.js';
import { ChatRegistry } from '../src/chat-registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { newHub } from './helpers/new-hub.js';

class FakeSocket extends EventEmitter {
  closed: { code?: number; reason?: string }[] = [];
  send(): void {}
  close(code?: number, reason?: string): void {
    this.closed.push({ code, reason });
    this.emit('close');
  }
}

describe('client too old', () => {
  it('a schema-invalid hello closes 4426 and is logged once a minute', () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        lines.push(String(chunk));
        cb();
      },
    });
    const registry = Registry.load(mkdtempSync(join(tmpdir(), 'patch-too-old-')));
    registry.bootstrapAccount();
    const hub = newHub({
      logger: pino({ level: 'info' }, sink),
      registry,
      presence: new PresenceTracker(),
      hostLink: new InProcessHostLink(),
      chatRegistry: new ChatRegistry(),
      idGenerator: () => 'id-1',
      helloTimeoutMs: 60_000,
    });
    for (let i = 0; i < 5; i++) {
      const fs = new FakeSocket();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (hub as any).onConnect(fs as unknown as WebSocket, `req-${i}`);
      fs.emit('message', Buffer.from(JSON.stringify({ type: 'hello', clientType: 42 })));
      expect(fs.closed[0]).toEqual({ code: CLOSE_CLIENT_TOO_OLD, reason: CLIENT_TOO_OLD_REASON });
    }
    expect(lines.filter((l) => l.includes('client too old'))).toHaveLength(1);
  });
});
