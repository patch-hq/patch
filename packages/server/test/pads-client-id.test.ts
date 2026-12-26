// A Pad made under an id the device chose is made once however often the request arrives (spec/12 § Changes on the socket).

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

describe('creating a pad under a client id', () => {
  let dir: string;
  let built: Awaited<ReturnType<typeof buildAll>>;
  let base: string;
  let bearer: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-pad-id-'));
    const user = generateUserKeypair(() => new Uint8Array(32).fill(7));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-test',
      surfaceKind: 'web',
      label: 'test',
      issuedAt: 1,
    });
    bearer = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-test',
      surfaceKind: 'web',
      label: 'test',
    });
    const link = new InProcessHostLink();
    built = await buildAll({ logger: false, registry, hostLink: link });
    await link.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/tmp/chat' });
    await link.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c2', folder: '/tmp/chat2' });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(built.app.server.address() as AddressInfo).port}`;
  }, 60_000);
  afterAll(async () => {
    await built.app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const post = async (body: object) => {
    const res = await fetch(`${base}/api/pads`, {
      method: 'POST',
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as { id?: string; error?: string } };
  };

  it('makes the pad under that id, and answers the same request again with the pad it made', async () => {
    const made = await post({ id: 'pad-aaaa', name: 'Once', chatId: 'c1' });
    expect(made).toMatchObject({ status: 200, body: { id: 'pad-aaaa' } });
    const again = await post({ id: 'pad-aaaa', name: 'Once', chatId: 'c1' });
    expect(again).toMatchObject({ status: 200, body: { id: 'pad-aaaa' } });
    const list = await fetch(`${base}/api/pads`, {
      headers: { authorization: `Bearer ${bearer}` },
    });
    const pads = ((await list.json()) as { pads: { id: string }[] }).pads;
    expect(pads.filter((p) => p.id === 'pad-aaaa')).toHaveLength(1);
  });

  it('refuses an id that another pad holds under a different name or chat, and one that is not an id', async () => {
    await post({ id: 'pad-bbbb', name: 'First', chatId: 'c1' });
    expect((await post({ id: 'pad-bbbb', name: 'Other', chatId: 'c1' })).status).toBe(409);
    expect((await post({ id: 'pad-bbbb', name: 'First', chatId: 'c2' })).status).toBe(409);
    expect((await post({ id: 'Bad Id!', name: 'x', chatId: 'c1' })).status).toBe(400);
  });

  it('still names the pad from its name when no id is sent', async () => {
    const made = await post({ name: 'No id here', chatId: 'c1' });
    expect(made.body.id).toBe('no-id-here');
  });
});
