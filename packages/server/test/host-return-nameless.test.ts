// spec/12 § Chat status: a host with no name cannot be named in the "was
// offline" line, so none is written and the server says so loudly.
import { randomUUID } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { generateUserKeypair, mintSurfaceCredential, mintDaemonKey } from '@patch/auth';
import { decode, encode, type WireEvent, WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { hostSnapshot } from './support/turn-facts.js';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { PresenceTracker } from '../src/presence.js';

const open = (ws: WebSocket): Promise<void> =>
  new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('a host with no name returns from an outage', () => {
  it('writes no line and logs the error', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'patch-nameless-'));
    const user = generateUserKeypair();
    const registry = Registry.load(dataDir);
    registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({
      hostId: 'daemon-1',
      publicKey: user.publicKey,
      issuedAt: Math.floor(Date.now() / 1000),
    });
    registry.upsertSurface({
      surfaceId: 'srf-1',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: Math.floor(Date.now() / 1000),
    });
    const logged: string[] = [];
    const { app } = await buildAll({
      registry,
      presence: new PresenceTracker(),
      logger: { level: 'error', stream: { write: (line: string) => void logged.push(line) } },
      hostAway: { graceMs: 0, restartWindowMs: 400, minReportedOutageMs: 0 },
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const url = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    try {
      const jwt = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'srf-1',
        surfaceKind: 'web',
        label: 'browser',
      });
      const surface = new WebSocket(`${url}/ws`);
      const surfaceFrames: WireEvent[] = [];
      surface.on('message', (raw: WebSocket.RawData) => {
        try {
          surfaceFrames.push(decode(Array.isArray(raw) ? Buffer.concat(raw) : (raw as Buffer)));
        } catch {
          // not a wire frame
        }
      });
      await open(surface);
      surface.send(
        encode({
          type: 'hello',
          protocol: WIRE_PROTOCOL_VERSION,
          clientType: 'surface-web',
          deviceId: randomUUID(),
          deviceName: 'Test',
          clientVersion: '1',
          auth: jwt,
        }),
      );
      const key = await mintDaemonKey({
        userPrivateKey: user.privateKey,
        hostId: 'daemon-1',
        label: 'h',
      });
      const connectHost = async (): Promise<{ ws: WebSocket; frames: WireEvent[] }> => {
        const ws = new WebSocket(`${url}/ws`);
        const frames: WireEvent[] = [];
        ws.on('message', (raw: WebSocket.RawData) => {
          try {
            frames.push(decode(Array.isArray(raw) ? Buffer.concat(raw) : (raw as Buffer)));
          } catch {
            // not a wire frame
          }
        });
        await open(ws);
        ws.send(
          encode({
            type: 'hello',
            clientType: 'host',
            clientVersion: '1',
            auth: key,
            protocol: WIRE_PROTOCOL_VERSION,
            outboxEpoch: 'test',
          }),
        );
        return { ws, frames };
      };
      const first = await connectHost();
      await sleep(300);
      first.ws.send(
        encode({ type: 'chat.spawned', hostId: 'daemon-1', chatId: 'c1', folder: '/p' }),
      );
      first.ws.send(
        encode(hostSnapshot('c1', { turns: [{ turnId: 't1', branchId: 'main' }] }, 'daemon-1')),
      );
      first.ws.send(
        encode({
          type: 'chat.state',
          permissionMode: 'bypassPermissions',
          chatId: 'c1',
          lastUpdated: Date.now(),
        }),
      );
      await sleep(300);
      first.ws.close();
      await sleep(600);
      const back = await connectHost();
      await sleep(300);
      back.ws.send(
        encode({ type: 'host.chat_facts', hostId: 'daemon-1', chats: [], complete: true }),
      );
      await sleep(500);
      expect(back.frames.some((f) => f.type === 'chat.host_offline_span')).toBe(false);
      expect(logged.join('')).toContain('the host has no name, line not written');
      back.ws.close();
      surface.close();
    } finally {
      await app.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
