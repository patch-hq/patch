// A peer that sends an unmasked frame is its own fault: the server closes the
// socket and logs at warn, not error (error lines get filed as server bugs).

import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { Writable } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { generateUserKeypair } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { PresenceTracker } from '../src/presence.js';

describe('peer websocket protocol errors', () => {
  it('logs an unmasked client frame at warn, not error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-wspeer-'));
    const lines: Array<{ level: number; msg?: string; err?: { message?: string } }> = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        for (const l of chunk.toString().split('\n')) if (l.trim()) lines.push(JSON.parse(l));
        cb();
      },
    });
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: generateUserKeypair() });
    const built = await buildAll({
      registry,
      presence: new PresenceTracker(),
      logger: { level: 'info', stream },
      hostAway: { graceMs: 0 },
    });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    const port = (built.app.server.address() as AddressInfo).port;
    try {
      await new Promise<void>((resolve, reject) => {
        const sock = net.connect(port, '127.0.0.1', () => {
          sock.write(
            'GET /ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
              'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
          );
        });
        let upgraded = false;
        sock.on('data', (d) => {
          if (!upgraded && d.toString().startsWith('HTTP/1.1 101')) {
            upgraded = true;
            // FIN+text, length 2, MASK bit clear: illegal from a client.
            sock.write(Buffer.from([0x81, 0x02, 0x68, 0x69]));
          }
        });
        sock.on('close', () => resolve());
        sock.on('error', reject);
      });
      await new Promise((r) => setTimeout(r, 100));
      const hit = lines.filter((l) => l.err?.message?.includes('MASK must be set'));
      expect(hit.length).toBeGreaterThan(0);
      expect(hit.every((l) => l.level === 40)).toBe(true);
    } finally {
      await built.app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
