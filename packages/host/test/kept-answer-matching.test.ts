// An answer the last host kept serves only a call that is the same in everything the person was shown and
// everything that will run, and is gone once used.

import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import type { ToolAsk } from '../src/permission/tool.js';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const daemons: Daemon[] = [];
afterEach(() => {
  for (const d of daemons.splice(0)) d.shutdown();
});

async function kept(
  tool: string,
  args: Record<string, unknown>,
  description: string,
  ask: ToolAsk = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'patch-kept-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-kept-folder-')));
  const host = (): Daemon => {
    const d = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: createMockSdkBackend(),
      ...withAvailability(fakeAccountService()),
      emit: () => undefined,
      logger: pino({ level: 'silent' }),
      now: () => 1_700_000_000_000,
      generateChatId: () => 'chat-1',
    });
    daemons.push(d);
    return d;
  };
  const first = host();
  const chatId = await first.spawner.spawn({ folder });
  void first.permissions.request(chatId, tool, args, description, undefined, undefined, ask);
  // A restart that finds the process gone asks nothing again; these are the calls of a process that survived.
  const file = join(home, 'chats', chatId, 'open-requests.json');
  const saved = readFileSync(file, 'utf8');
  const second = host();
  second.startup.hydrate();
  await sleep(100);
  writeFileSync(file, saved);
  second.permissions.restore(chatId);
  const [card] = second.permissions.requestsFor(chatId);
  second.permissions.respond({ requestId: card!.requestId, decision: 'approve' });
  const again = (
    a: Record<string, unknown> = args,
    d: string = description,
    k: ToolAsk = ask,
    t: string = tool,
  ) => second.permissions.request(chatId, t, a, d, undefined, undefined, k);
  const open = () => second.permissions.requestsFor(chatId);
  return { again, open, daemon: second, chatId };
}

const settled = (p: Promise<unknown>): Promise<boolean> =>
  Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 30))]);

describe('a kept answer', () => {
  it('serves the same call once, and the second is asked', async () => {
    const t = await kept('Bash', { command: 'echo harmless' }, 'say hi', { callId: 'c1' });
    expect(await t.again()).toMatchObject({ approve: true });
    void t.again();
    expect(t.open()).toHaveLength(1);
  });

  it('never serves a call with other arguments, for a tool with no call id', async () => {
    const t = await kept('patch_browser_mouse', { x: 1 }, 'Use the browser');
    expect(await settled(t.again({ x: 2 }))).toBe(false);
    expect(t.open()).toHaveLength(1);
  });

  it('never serves Bash rm after Bash echo', async () => {
    const t = await kept('Bash', { command: 'echo harmless' }, 'say hi');
    expect(await settled(t.again({ command: 'rm -rf ~' }))).toBe(false);
    expect(t.open()).toHaveLength(1);
  });

  it('never serves a call whose description differs', async () => {
    const t = await kept('patch_browser_mouse', { x: 1 }, 'Use the browser');
    expect(await settled(t.again({ x: 1 }, 'Something else'))).toBe(false);
  });

  it('never serves a call with another id where the kept one had an id', async () => {
    const t = await kept('Bash', { command: 'ls' }, 'list', { callId: 'c1' });
    expect(await settled(t.again({ command: 'ls' }, 'list', { callId: 'c2' }))).toBe(false);
  });

  it('never serves a call of a different card (family)', async () => {
    const t = await kept('Bash', { command: 'ls' }, 'list', {
      callId: 'c1',
      family: 'command.run',
    });
    expect(
      await settled(t.again({ command: 'ls' }, 'list', { callId: 'c1', family: 'edit.file' })),
    ).toBe(false);
  });

  it('ends with the turn it was kept for, so a later call asks', async () => {
    const t = await kept('patch_browser_mouse', { x: 1 }, 'Use the browser');
    t.daemon.permissions.turnEnded(t.chatId, t.daemon.events.branchIdFor(t.chatId));
    expect(await settled(t.again())).toBe(false);
    expect(t.open()).toHaveLength(1);
  });

  it('is never served to a restricted turn', async () => {
    const t = await kept('patch_browser_mouse', { x: 1 }, 'Use the browser');
    t.daemon.chatState.require(t.chatId).restricted = true;
    expect(await settled(t.again())).toBe(false);
    expect(t.open()).toHaveLength(1);
  });
});
