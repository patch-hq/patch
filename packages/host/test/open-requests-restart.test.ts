// A Patch tool's approval open when the host goes down: the call that asked ends with the host, so the card is
// put back and its answer is kept for the tool's next call.

import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { chatDirOf, createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const TOOL = 'patch_browser_mouse';
const daemons: Daemon[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const d of daemons.splice(0)) d.shutdown();
});

async function askedThenRestarted() {
  const home = mkdtempSync(join(tmpdir(), 'patch-open-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-open-folder-')));
  let now = 1_700_000_000_000;
  const events: WireEvent[] = [];
  const meta = createMetaStore(home);
  const host = (): Daemon => {
    const d = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: createMockSdkBackend(),
      ...withAvailability(fakeAccountService()),
      emit: (e) => void events.push(e),
      logger: pino({ level: 'silent' }),
      now: () => now,
      generateChatId: () => 'chat-1',
    });
    daemons.push(d);
    return d;
  };
  const first = host();
  const chatId = await first.spawner.spawn({ folder });
  const ask = (d: Daemon) => d.permissions.request(chatId, TOOL, {}, 'Use the browser');
  void ask(first);
  const [card] = first.permissions.requestsFor(chatId);

  const after = (ms: number) => {
    now += ms;
    const d = host();
    d.startup.hydrate();
    return { daemon: d };
  };
  return { chatId, card: card!, ask, after, events, meta };
}

it('keeps the card, keeps the answer, and gives it to the next call once', async () => {
  const t = await askedThenRestarted();
  const { daemon } = t.after(1000);
  expect(daemon.permissions.snapshot()).toEqual([t.card]);

  const { requestId } = t.card;
  daemon.permissions.respond({ requestId, decision: 'approve' });
  expect(daemon.permissions.snapshot()).toEqual([]);
  expect(await t.ask(daemon)).toMatchObject({ approve: true });

  void t.ask(daemon);
  expect(daemon.permissions.requestsFor(t.chatId)).toHaveLength(1);
});

it('gives the card back to a call that asks again first', async () => {
  const t = await askedThenRestarted();
  const { daemon } = t.after(1000);
  const again = t.ask(daemon);
  expect(daemon.permissions.snapshot()).toEqual([t.card]);
  daemon.permissions.respond({ requestId: t.card.requestId, decision: 'deny' });
  expect(await again).toMatchObject({ approve: false, by: 'user' });
});

it('is still open two hours later: nothing expires it', async () => {
  const t = await askedThenRestarted();
  const { daemon } = t.after(2 * 60 * 60 * 1000);
  expect(t.events.filter((e) => e.type === 'chat.permission_response')).toEqual([]);
  expect(daemon.permissions.snapshot()).toEqual([t.card]);
  void t.ask(daemon);
  expect(daemon.permissions.requestsFor(t.chatId)).toHaveLength(1);
});

it('puts back a request a host that expired approvals kept, without its window', async () => {
  const t = await askedThenRestarted();
  const file = join(chatDirOf(t.meta, t.chatId), 'open-requests.json');
  const kept = JSON.parse(readFileSync(file, 'utf8')) as { requests: Array<{ ev: object }> };
  kept.requests[0]!.ev = { ...kept.requests[0]!.ev, expiry: { at: 1, windowMs: 1 } };
  writeFileSync(file, JSON.stringify(kept));
  const { daemon } = t.after(1000);
  expect(daemon.permissions.snapshot()).toEqual([t.card]);
  expect(daemon.permissions.snapshot()[0]!.expiry).toBeUndefined();
});
