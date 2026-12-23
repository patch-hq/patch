// A DECLARED status outlives the things that would quietly lose it
// (spec/04 § Current status).
//
// `statusSummary`/`statusKind` are ordinarily generated per turn and held in
// memory: cheap, disposable, rebuilt on the next tick. A status the AGENT
// declared is a different kind of fact — it is the chat saying "I am blocked on
// you" or "this one is worth your morning", and it is the only reason a hidden
// job is in the list at all. Three things used to be able to erase it, all of
// them silently, and each has a test here.

import { hasOpenDecisions } from '../src/chat/decisions.js';
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const silent = pino({ level: 'silent' });
const NOW = 1_700_000_000_000;

function makeHost(home: string, events: WireEvent[]) {
  let id = 0;
  return new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => NOW,
    generateChatId: () => `chat-${++id}`,
  });
}

async function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-declared-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-declared-folder-')));
  mkdirSync(folder, { recursive: true });
  const events: WireEvent[] = [];
  const daemon = makeHost(home, events);
  const chatId = await daemon.spawner.spawn({ folder });
  await daemon.lifecycle.setArchived(chatId, true);
  return { home, folder, daemon, chatId, events };
}

describe('a declared status survives what would erase a generated one', () => {
  it('survives a host restart — every deploy performs one', async () => {
    const { home, daemon, chatId } = await setup();
    daemon.decisions.post(chatId, [
      { card: { kind: 'todo', title: 'Needs you', items: ['plug the drive in'] }, images: [] },
    ]);
    expect(daemon.chatState.get(chatId)?.status).toBe('active');

    // A second host over the same home is exactly what a deploy leaves behind.
    const restarted = makeHost(home, []);
    await restarted.startup.hydrate();
    const state = restarted.chatState.get(chatId);
    expect(
      hasOpenDecisions(restarted.chatState.require(chatId)),
      'the card must still be open',
    ).toBe(true);
    expect(state?.status, 'and it must not go back into hiding').toBe('active');
  });

  it('is NOT cleared by a machine turn — the chat carrying on is not somebody reading it', async () => {
    const { daemon, chatId } = await setup();
    daemon.decisions.post(chatId, [
      { card: { kind: 'todo', title: 'Needs you', items: ['sign the form'] }, images: [] },
    ]);
    await daemon.intake.sendInput({
      chatId,
      message: '[wake] checking again',
      localId: 'm1',
      origin: 'machine',
    });
    const state = daemon.chatState.get(chatId);
    expect(hasOpenDecisions(daemon.chatState.require(chatId))).toBe(true);
    expect(state?.decisions).toHaveLength(1);
  });

  it('IS cleared by a user turn — that is the one thing that means they saw it', async () => {
    const { daemon, chatId } = await setup();
    await daemon.lifecycle.declareReport(chatId, 'the backup has been failing since Tuesday');
    await daemon.intake.sendInput({ chatId, message: 'ok, looking', localId: 'u1' });
    const state = daemon.chatState.get(chatId);
    expect(state?.declaredStatus).toBeNull();
    expect(state?.statusKind).toBeNull();
  });

  it('a user message leaves an open card standing; only settling it closes it', async () => {
    const { daemon, chatId } = await setup();
    daemon.decisions.post(chatId, [
      { card: { kind: 'todo', title: 'Needs you', items: ['sign the form'] }, images: [] },
    ]);
    await daemon.intake.sendInput({ chatId, message: 'side remark', localId: 'u2' });
    expect(hasOpenDecisions(daemon.chatState.require(chatId))).toBe(true);
  });

  it('a report on an already-active chat still lands, without an un-archive', async () => {
    const { daemon, folder } = await setup();
    const activeChat = await daemon.spawner.spawn({ folder });
    await daemon.lifecycle.declareReport(activeChat, 'found three duplicates');
    const state = daemon.chatState.get(activeChat);
    expect(state?.status).toBe('active');
    expect(state?.statusKind).toBe('report');
    expect(state?.statusSummary).toBe('found three duplicates');
  });
});
