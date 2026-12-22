import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatStateEvent, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { APPROVAL_ANSWER_TIMEOUT_MS } from '../src/chat/permissionPolicy.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { asServerSees } from './serverView.js';
import { fakeAccountService } from '../src/testingAccountService.js';

const silent = pino({ level: 'silent' });

function setup(home = mkdtempSync(join(tmpdir(), 'patch-unhide-'))) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-unhide-folder-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: createMockSdkBackend(),
    accountService: fakeAccountService(),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, events, folder, metaStore, home };
}

async function tick(ms = 20): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

/** What a surface is shown: the derived `hidden` on the latest state frame. */
function shown(events: WireEvent[], chatId: string): boolean {
  const last = asServerSees(events)
    .filter((e): e is ChatStateEvent => e.type === 'chat.state' && e.chatId === chatId)
    .at(-1);
  return last?.hidden === false;
}

function pendingRequestId(events: WireEvent[]): string {
  const req = events.find((e) => e.type === 'chat.permission_request');
  expect(req).toBeDefined();
  return (req as unknown as { requestId: string }).requestId;
}

// spec/04 § Hidden — what a surface is shown is derived: the persisted `hidden`
// is the person's intent, and a chat that needs them (a declared question or
// report, a pending permission or question) shows regardless, then re-hides.

const SPAWN = { hidden: true, permissionMode: 'default', prompt: '[[bash-permission]]' } as const;

describe('a declared status shows a hidden chat until it is cleared', () => {
  it('a report surfaces it and re-hides when the next person turn clears it', async () => {
    const { daemon, events, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder, hidden: true });
    await daemon.lifecycle.declareReport(chatId, 'Found three listings');
    expect(shown(events, chatId)).toBe(true);
    expect(metaStore.read(chatId)?.hidden).toBe(true);

    await daemon.pump.sendInput({ chatId, message: 'thanks', localId: 'L1' });
    await tick();
    expect(shown(events, chatId)).toBe(false);
    expect(metaStore.read(chatId)?.hidden).toBe(true);
  });

  it('a question surfaces it and re-hides when it is resolved', async () => {
    const { daemon, events, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder, hidden: true });
    daemon.decisions.post(chatId, [
      { card: { kind: 'todo', title: 'Needs you', items: ['Which number?'] }, images: [] },
    ]);
    expect(shown(events, chatId)).toBe(true);

    daemon.decisions.withdraw(
      chatId,
      daemon.decisions.list(chatId).map((d) => d.id),
    );
    expect(shown(events, chatId)).toBe(false);
    expect(metaStore.read(chatId)?.hidden).toBe(true);
  });

  it('is still shown after a restart', async () => {
    const first = setup();
    const chatId = await first.daemon.spawner.spawn({ folder: first.folder, hidden: true });
    first.daemon.decisions.post(chatId, [
      { card: { kind: 'todo', title: 'Needs you', items: ['Which number?'] }, images: [] },
    ]);

    const second = setup(first.home);
    second.daemon.startup.hydrate();
    second.daemon.emitState(chatId);
    expect(shown(second.events, chatId)).toBe(true);
    expect(second.metaStore.read(chatId)?.hidden).toBe(true);
  });
});

describe('a pending prompt shows a hidden chat until it settles', () => {
  it('a permission request surfaces it, and answering re-hides it', async () => {
    const { daemon, events, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder, ...SPAWN });
    await tick();
    expect(daemon.chatState.get(chatId)?.activity).toBe('awaiting-permission');
    expect(shown(events, chatId)).toBe(true);
    expect(metaStore.read(chatId)?.hidden).toBe(true);

    daemon.permissions.respond({ requestId: pendingRequestId(events), decision: 'deny' });
    await tick();
    expect(shown(events, chatId)).toBe(false);
    expect(metaStore.read(chatId)?.hidden).toBe(true);
  });

  it('an AskUserQuestion surfaces it, and answering re-hides it', async () => {
    const { daemon, events, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({
      folder,
      hidden: true,
      prompt: '[[ask-user-question]]',
    });
    await tick();
    expect(shown(events, chatId)).toBe(true);

    daemon.permissions.respond({
      requestId: pendingRequestId(events),
      decision: 'approve_with_edits',
      editedNewString: JSON.stringify({ 'Which date library should we use?': 'date-fns' }),
    });
    await tick();
    expect(shown(events, chatId)).toBe(false);
    expect(metaStore.read(chatId)?.hidden).toBe(true);
  });

  it('an approval that expires unanswered re-hides it', async () => {
    vi.useFakeTimers();
    try {
      const { daemon, events, folder, metaStore } = setup();
      const chatId = await daemon.spawner.spawn({ folder, ...SPAWN });
      await vi.advanceTimersByTimeAsync(50);
      expect(shown(events, chatId)).toBe(true);

      await vi.advanceTimersByTimeAsync(APPROVAL_ANSWER_TIMEOUT_MS + 1000);
      expect(shown(events, chatId)).toBe(false);
      expect(metaStore.read(chatId)?.hidden).toBe(true);
      expect(daemon.chatState.get(chatId)?.hiddenNotice).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the intent changes only by the person', () => {
  it('machine messages, wakes and watches leave it hidden', async () => {
    const { daemon, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder, hidden: true });
    daemon.wakes.schedule(chatId, { in: '1h', message: 'later' });
    daemon.watches.start(chatId, { command: 'sleep 1', description: 'w', timeoutSec: 60 });
    await daemon.pump.sendInput({ chatId, message: 'tick', localId: 'L1', origin: 'machine' });
    await daemon.pump.sendInput({
      chatId,
      message: 'from a sibling',
      localId: 'L2',
      origin: 'machine',
      fromAgent: true,
    });
    await tick();
    await daemon.watches.deliver(chatId, 'watch finished');
    await tick();
    expect(daemon.chatState.get(chatId)?.hidden).toBe(true);
  });

  it("the user's own message un-hides it for good", async () => {
    const { daemon, events, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder, hidden: true });
    await daemon.pump.sendInput({ chatId, message: 'hi', localId: 'L1', fromUser: true });
    await tick();
    expect(metaStore.read(chatId)?.hidden ?? false).toBe(false);
    expect(shown(events, chatId)).toBe(true);

    await daemon.lifecycle.declareReport(chatId, 'done');
    await daemon.pump.sendInput({ chatId, message: 'ok', localId: 'L2' });
    await tick();
    expect(shown(events, chatId)).toBe(true);
  });

  it('Hide and Show stick', async () => {
    const { daemon, events, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.lifecycle.setHidden(chatId, true);
    expect(metaStore.read(chatId)?.hidden).toBe(true);
    expect(shown(events, chatId)).toBe(false);

    await daemon.lifecycle.setHidden(chatId, false);
    expect(metaStore.read(chatId)?.hidden).toBe(false);
    expect(shown(events, chatId)).toBe(true);
  });

  it('a meta.json written with the retired hiddenByUser still loads', async () => {
    const { daemon, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder, hidden: true });
    const file = metaStore.pathFor(chatId);
    const meta = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...meta, hiddenByUser: true }));
    expect(metaStore.read(chatId)?.hidden).toBe(true);
  });
});
