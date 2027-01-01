import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatStateEvent, WireEvent } from '@patch/wire';
import { LateRuns } from '../src/permission/late.js';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { asServerSees } from './serverView.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const silent = pino({ level: 'silent' });

function setup(home = mkdtempSync(join(tmpdir(), 'patch-unhide-'))) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-unhide-folder-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  let id = 0;
  const clock = { now: 1_700_000_000_000 };
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => clock.now,
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, events, folder, metaStore, home, clock };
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

    await daemon.intake.sendInput({ chatId, message: 'thanks', localId: 'L1' });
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

  it('an approval nobody answers keeps it in view, however long it waits', async () => {
    vi.useFakeTimers();
    try {
      const { daemon, events, folder, metaStore } = setup();
      const chatId = await daemon.spawner.spawn({ folder, ...SPAWN });
      await vi.advanceTimersByTimeAsync(50);
      expect(shown(events, chatId)).toBe(true);

      await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
      expect(shown(events, chatId)).toBe(true);
      expect(daemon.permissions.hasPending(chatId)).toBe(true);
      expect(metaStore.read(chatId)?.hidden).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a request of Patch waits on a person and shows a hidden chat', () => {
  const card = {
    actionId: 'computer.stop',
    area: 'computers',
    title: 'Restart Patch',
    details: [],
    canAlways: true,
  } as const;

  it('shows the chat that asked, for as long as it waits, and re-hides it once it is answered', async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder, hidden: true });
    expect(shown(events, chatId)).toBe(false);
    void daemon.permissions.ask(chatId, 'ap-1', { card });
    await tick();
    expect(shown(events, chatId)).toBe(true);

    vi.useFakeTimers();
    try {
      await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    } finally {
      vi.useRealTimers();
    }
    expect(shown(events, chatId)).toBe(true);

    daemon.permissions.respond({ requestId: 'ap-1', decision: 'approve', fromApp: true });
    await tick();
    expect(shown(events, chatId)).toBe(false);
  });

  it('keeps the chat shown when the call that asked has gone, until the host has run what was allowed', async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder, hidden: true });
    const told: string[] = [];
    let finish: (() => void) | undefined;
    daemon.permissions.setLate(
      new LateRuns({
        inject: () =>
          new Promise((resolve) => (finish = () => resolve({ status: 200, body: 'ok' }))),
        say: () => undefined,
        record: (_c, localId) => void told.push(localId),
        render: (id) => id,
        restrictedNow: () => false,
        cancel: () => undefined,
      }),
    );
    const left = new AbortController();
    const run = { method: 'POST', path: '/x', body: {}, restricted: false };
    void daemon.permissions.ask(chatId, 'ap-3', { card, run }, left.signal);
    await tick();
    expect(shown(events, chatId)).toBe(true);
    left.abort();
    await tick();
    // Nobody is waiting on the call any more, and the person has not yet answered.
    expect(daemon.permissions.hasPending(chatId)).toBe(true);
    expect(shown(events, chatId)).toBe(true);

    daemon.permissions.respond({ requestId: 'ap-3', decision: 'approve', fromApp: true });
    await vi.waitFor(() => expect(finish).toBeDefined());
    finish!();
    await vi.waitFor(() => expect(told).toEqual(['permission:ap-3']));
  });

  it('shows the hidden chat a subagent works for, since that is where the card is', async () => {
    const { daemon, events, folder } = setup();
    const parent = await daemon.spawner.spawn({ folder, hidden: true });
    const helper = await daemon.spawner.spawn({
      folder,
      hidden: true,
      subagent: { parentChatId: parent, label: 'helper' },
    });
    void daemon.permissions.ask(helper, 'ap-2', { card });
    await tick();
    expect(daemon.permissions.requestsFor(parent).map((r) => r.requestId)).toEqual(['ap-2']);
    expect(shown(events, parent)).toBe(true);
  });
});

describe('hiding a chat that already needs the user', () => {
  const card = (title: string) => [
    { card: { kind: 'todo' as const, title, items: ['Which number?'] }, images: [] },
  ];

  it('holds over a report, and a later report shows it', async () => {
    const { daemon, events, folder, clock } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.lifecycle.declareReport(chatId, 'Found three listings');
    clock.now += 1000;
    await daemon.lifecycle.setHidden(chatId, true);
    expect(shown(events, chatId)).toBe(false);

    clock.now += 1000;
    await daemon.lifecycle.declareReport(chatId, 'Found a fourth');
    expect(shown(events, chatId)).toBe(true);
  });

  it('holds over a card, through a restart, and a later card shows it', async () => {
    const first = setup();
    const chatId = await first.daemon.spawner.spawn({ folder: first.folder });
    first.daemon.decisions.post(chatId, card('One'));
    first.clock.now += 1000;
    await first.daemon.lifecycle.setHidden(chatId, true);
    expect(shown(first.events, chatId)).toBe(false);

    const second = setup(first.home);
    second.clock.now = first.clock.now + 1000;
    second.daemon.startup.hydrate();
    second.daemon.emitState(chatId);
    expect(shown(second.events, chatId)).toBe(false);

    second.daemon.decisions.post(chatId, card('Two'));
    expect(shown(second.events, chatId)).toBe(true);
  });

  it('holds over a pending permission request', async () => {
    const { daemon, events, folder, clock } = setup();
    const chatId = await daemon.spawner.spawn({ folder, ...SPAWN, hidden: false });
    await tick();
    expect(daemon.chatState.get(chatId)?.activity).toBe('awaiting-permission');
    clock.now += 1000;
    await daemon.lifecycle.setHidden(chatId, true);
    expect(shown(events, chatId)).toBe(false);
  });

  it('holds over a failed turn', async () => {
    const { daemon, events, folder, clock } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    daemon.chatState.setActivity(chatId, 'errored');
    daemon.chatState.setLastError(chatId, { code: 'sdk_error', message: 'boom', at: clock.now });
    clock.now += 1000;
    await daemon.lifecycle.setHidden(chatId, true);
    expect(shown(events, chatId)).toBe(false);
  });

  it('hides a hidden chat again after a question brought it back', async () => {
    const { daemon, events, folder, clock } = setup();
    const chatId = await daemon.spawner.spawn({ folder, hidden: true });
    clock.now += 1000;
    daemon.decisions.post(chatId, card('One'));
    expect(shown(events, chatId)).toBe(true);
    clock.now += 1000;
    await daemon.lifecycle.setHidden(chatId, true);
    expect(shown(events, chatId)).toBe(false);
  });
});

describe('the intent changes only by the person', () => {
  it('machine messages, wakes and watches leave it hidden', async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder, hidden: true });
    daemon.wakes.schedule(chatId, { in: '1h', message: 'later' });
    await daemon.watches
      .prepare(chatId, { command: 'sleep 1', description: 'w', timeoutSec: 60 })
      .run();
    await daemon.intake.sendInput({ chatId, message: 'tick', localId: 'L1', origin: 'machine' });
    await daemon.intake.sendInput({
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
    expect(events.filter((e) => e.type === 'chat.message').at(-2)).toMatchObject({
      content: '[watch] watch finished',
      line: { type: 'trigger', source: 'watch', detail: 'watch finished' },
    });
  });

  it("the user's own message un-hides it for good", async () => {
    const { daemon, events, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder, hidden: true });
    await daemon.intake.sendInput({ chatId, message: 'hi', localId: 'L1', fromUser: true });
    await tick();
    expect(metaStore.read(chatId)?.hidden ?? false).toBe(false);
    expect(shown(events, chatId)).toBe(true);

    await daemon.lifecycle.declareReport(chatId, 'done');
    await daemon.intake.sendInput({ chatId, message: 'ok', localId: 'L2' });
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
});
