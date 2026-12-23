// A restart is bounded (spec/12 § Server restarts): closing the server never
// waits on a request still open, and a socket that ignores the going-away
// notice is cut after a moment.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import WebSocket from 'ws';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { build } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

describe('server shutdown', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-shutdown-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('does not wait for a request that never finishes', async () => {
    const app = await build({ registry: Registry.load(dir), hostLink: new InProcessHostLink() });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    // A body that is announced and never sent: the server is left waiting on it.
    const req = http.request(`http://127.0.0.1:${port}/api/auth/pair/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': '100' },
    });
    req.on('error', () => {});
    req.write('{');
    await new Promise((r) => setTimeout(r, 100));
    const started = Date.now();
    await app.close();
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('cuts a socket that never answers the going-away notice', async () => {
    const app = await build({ registry: Registry.load(dir), hostLink: new InProcessHostLink() });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const client = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    client.on('error', () => {});
    await new Promise<void>((resolve) => client.once('open', () => resolve()));
    // A phone asleep: it never reads the close frame, so it never answers it.
    (client as unknown as { _socket: { pause(): void } })._socket.pause();
    const started = Date.now();
    await app.close();
    expect(Date.now() - started).toBeLessThan(6_000);
    client.terminate();
  }, 40_000);
});
