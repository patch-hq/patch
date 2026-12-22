// What the server does with a host's phone.control (spec/06 § patch_phone).

import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { WireTestClient } from '@patch/wire/test-client';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A server with chat `mine` on host d1 and chat `theirs` on host d2. */
async function boot({ phoneControl }: { phoneControl: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'patch-phone-control-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const user = generateUserKeypair(() => new Uint8Array(32).fill(23));
  const registry = Registry.load(dir);
  registry.bootstrapAccount({ keypair: user });
  const credential = async (surfaceKind: 'terminal' | 'mobile' | 'web') => {
    const surface = { surfaceId: `srf-${surfaceKind}`, surfaceKind, label: surfaceKind };
    registry.upsertSurface({ ...surface, issuedAt: 1 });
    return mintSurfaceCredential({ userPrivateKey: user.privateKey, ...surface });
  };
  const hostLink = new InProcessHostLink();
  const built = await buildAll({ logger: false, registry, hostLink });
  cleanups.push(() => built.app.close());
  const headers = { authorization: `Bearer ${await credential('terminal')}` };
  await built.app.inject({
    method: 'PATCH',
    url: '/api/settings/shared',
    headers,
    payload: { experimentalPhoneControl: phoneControl },
  });
  for (const [chatId, hostId] of [
    ['mine', 'd1'],
    ['theirs', 'd2'],
  ] as const) {
    await hostLink.emit({ type: 'chat.spawned', chatId, hostId, folder: '/tmp/p' }, hostId);
  }
  const bell = async (): Promise<string[]> => {
    const res = await built.app.inject({ method: 'GET', url: '/api/notifications', headers });
    return res.json<{ items: { message: string }[] }>().items.map((i) => i.message);
  };
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = built.app.server.address() as AddressInfo;
  /** A connected surface, with every phone.control it has been sent. */
  const connect = async (surfaceKind: 'mobile' | 'web') => {
    const client = new WireTestClient({
      url: `ws://127.0.0.1:${port}/ws`,
      auth: await credential(surfaceKind),
    });
    const received: WireEvent[] = [];
    client.on('phone.control', (e) => received.push(e));
    const online = client.waitFor('auth.ok');
    await client.connect();
    await online;
    cleanups.push(() => client.close());
    return { client, received };
  };
  return { hostLink, bell, connect };
}

const command = { kind: 'media', action: 'pause' } as const;
const control = (chatId: string): WireEvent => ({ type: 'phone.control', chatId, command });

describe('phone.control from a host', () => {
  it('reaches a phone once, and no other surface', async () => {
    const { hostLink, connect } = await boot({ phoneControl: true });
    const phone = await connect('mobile');
    const web = await connect('web');
    const after = [phone, web].map((s) => s.client.waitFor('notify'));
    await hostLink.emit(control('mine'));
    // Sent after it on the same sockets, so whatever it sent has arrived.
    await hostLink.emit({ type: 'notify', chatId: 'mine', message: 'after', channel: 'speakers' });
    await Promise.all(after);
    expect(phone.received).toEqual([control('mine')]);
    expect(web.received).toEqual([]);
  });

  it.each([
    { kind: 'podcast', url: 'https://example.com/ep' },
    { kind: 'install', apkUrl: 'https://example.com/a.apk', label: 'x' },
  ] as const)('refuses the $kind an older host still sends', async (retired) => {
    const { hostLink, bell, connect } = await boot({ phoneControl: true });
    const phone = await connect('mobile');
    const after = phone.client.waitFor('notify');
    await hostLink.emit({ type: 'phone.control', chatId: 'mine', command: retired });
    await hostLink.emit({ type: 'notify', chatId: 'mine', message: 'after', channel: 'speakers' });
    await after;
    expect(phone.received).toEqual([]);
    expect((await bell()).filter((m) => m !== 'after')).toEqual([
      expect.stringContaining('only media keys can be sent'),
    ]);
  });

  it('is reported in the bell when no phone is connected', async () => {
    const { hostLink, bell } = await boot({ phoneControl: true });
    await hostLink.emit(control('mine'));
    expect(await bell()).toEqual([expect.stringContaining('Could not reach your phone (media)')]);
  });

  it.each([
    ['the setting is off', false, 'mine', 'Phone control is off'],
    ['the chat is on another host', true, 'theirs', 'the chat is not on that computer'],
    ['the chat is unknown', true, 'nowhere', 'the chat is not on that computer'],
  ])('is refused when %s', async (_name, phoneControl, chatId, refusal) => {
    const { hostLink, bell, connect } = await boot({ phoneControl });
    const phone = await connect('mobile');
    const after = phone.client.waitFor('notify');
    await hostLink.emit(control(chatId));
    await hostLink.emit(control(chatId));
    await hostLink.emit({ type: 'notify', chatId: 'mine', message: 'after', channel: 'speakers' });
    await after;
    expect(phone.received).toEqual([]);
    expect((await bell()).filter((m) => m !== 'after')).toEqual([expect.stringContaining(refusal)]);
  });
});
