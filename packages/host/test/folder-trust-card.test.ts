// A person's message into a folder that holds config trust would load asks once first (spec/04 § Folder trust).

import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

let daemon: Daemon | undefined;
afterEach(() => daemon?.shutdown());

async function setup(config: 'mcp' | 'none' = 'mcp') {
  const home = mkdtempSync(join(tmpdir(), 'patch-trust-card-home-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-trust-card-')));
  if (config === 'mcp') writeFileSync(join(folder, '.mcp.json'), '{}');
  else mkdirSync(join(folder, 'src'));
  const events: WireEvent[] = [];
  let id = 0;
  const host = () =>
    (daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: createMockSdkBackend(),
      ...withAvailability(fakeAccountService()),
      emit: (e) => void events.push(e),
      logger: pino({ level: 'silent' }),
      generateChatId: () => `chat-${++id}`,
    }));
  const d = host();
  const chatId = await d.spawner.spawn({ folder });
  const send = (localId: string, more: object = { fromUser: true }) =>
    d.intake.sendInput({ chatId, message: 'hello', localId, ...more } as never);
  const card = () =>
    d.permissions.requestsFor(chatId).find((r) => r.request.access?.request === 'folder.trust');
  return { d, host, folder, chatId, events, send, card };
}

describe('the first message into a folder nobody has decided about', () => {
  it('raises Trust this folder, and trusts the folder when the person does', async () => {
    const t = await setup();
    void t.send('m1');
    await vi.waitFor(() => expect(t.card()).toBeDefined());
    expect(t.card()!.request.access).toMatchObject({ buttons: { yes: 'Trust', no: 'Not now' } });
    expect(t.d.folderTrust.isTrusted(t.folder)).toBe(false);
    t.d.permissions.respond({ requestId: t.card()!.requestId, decision: 'approve', fromApp: true });
    await vi.waitFor(() => expect(t.d.folderTrust.isTrusted(t.folder)).toBe(true));
  });

  it('keeps Not now, and does not ask again', async () => {
    const t = await setup();
    void t.send('m1');
    await vi.waitFor(() => expect(t.card()).toBeDefined());
    t.d.permissions.respond({ requestId: t.card()!.requestId, decision: 'deny', fromApp: true });
    await vi.waitFor(() => expect(t.d.folderTrust.wasAsked(t.folder)).toBe(true));
    expect(t.d.folderTrust.isTrusted(t.folder)).toBe(false);
    void t.send('m2');
    await new Promise((r) => setTimeout(r, 50));
    expect(t.card()).toBeUndefined();
  });

  it('counts a message sent instead as Not now, and runs', async () => {
    const t = await setup();
    void t.send('m1');
    await vi.waitFor(() => expect(t.card()).toBeDefined());
    void t.send('m2');
    await vi.waitFor(() => expect(t.card()).toBeUndefined());
    expect(t.d.folderTrust.wasAsked(t.folder)).toBe(true);
    expect(t.d.folderTrust.isTrusted(t.folder)).toBe(false);
  });

  it('closes the card when the host that asked has gone, with the folder still undecided', async () => {
    const t = await setup();
    void t.send('m1');
    await vi.waitFor(() => expect(t.card()).toBeDefined());
    const { requestId } = t.card()!;
    t.d.shutdown();
    const next = t.host();
    next.startup.hydrate();
    await next.sessionTurns.resume(t.chatId);
    expect(t.events.filter((e) => e.type === 'chat.permission_response')).toMatchObject([
      { requestId, withdrawn: true, cause: 'ended' },
    ]);
    expect(next.permissions.requestsFor(t.chatId).map((r) => r.requestId)).not.toContain(requestId);
    expect(next.folderTrust.wasAsked(t.folder)).toBe(false);
  });

  it('is not put to a folder with no config', async () => {
    const t = await setup('none');
    void t.send('m1');
    await new Promise((r) => setTimeout(r, 50));
    expect(t.card()).toBeUndefined();
  });

  it('is never put for a turn nobody is there for', async () => {
    const t = await setup();
    void t.send('m1', { origin: 'machine' });
    await new Promise((r) => setTimeout(r, 50));
    expect(t.card()).toBeUndefined();
  });
});
