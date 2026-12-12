// Messages between chats, the Manager's home and the host log, over a backend that holds a turn until released.

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { type HostOptions } from '../src/hostOptions.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import { asServerSees } from './serverView.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

/**
 * A backend whose turn runs one "tool batch": it blocks until released, then
 * asks the runner what to say at the tool boundary (as the SDK's PostToolBatch
 * hook does), records the answer, and finishes.
 */
function boundaryBackend() {
  const prompts: string[] = [];
  const gates: Array<() => void> = [];
  const backend: SdkBackend = {
    async *run(opts): AsyncIterable<{ type: string; [k: string]: unknown }> {
      prompts.push(opts.prompt);
      await new Promise<void>((resolve) => gates.push(resolve));
      yield { type: 'assistant', content: `reply:${opts.prompt}`, sessionId: 'sess' };
      yield { type: 'result', sessionId: 'sess' };
    },
  };
  const releaseNext = (): void => gates.shift()?.();
  return { backend, prompts, releaseNext };
}

function setup(backend: SdkBackend, extra: Partial<HostOptions> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-boundary-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-bfolder-')));
  mkdirSync(folder, { recursive: true });
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: withSessions(backend),
    accountService: fakeAccountService(),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
    ...extra,
  });
  return { daemon, events, folder };
}

const tick = (ms = 15): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("changing the Manager's home (spec/06 § Changing home)", () => {
  const okBackend = (prompts: string[]): SdkBackend => ({
    async *run(opts): AsyncIterable<{ type: string; [k: string]: unknown }> {
      prompts.push(opts.prompt);
      yield { type: 'assistant', content: 'ok', sessionId: 'sess' };
      yield { type: 'result', sessionId: 'sess' };
    },
  });

  it('continues the numbering, marks the handover, and sends the approved summary as an ordinary message', async () => {
    const prompts: string[] = [];
    const { daemon, events, folder } = setup(okBackend(prompts));
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.specialThread.handOver(chatId, {
      nextSeq: 40,
      fromHostName: 'Laptop',
      toHostName: 'Server',
      message: 'Recent conversation: user: hello',
    });

    const messages = events.filter((e) => e.type === 'chat.message') as Array<{
      seq: number;
      role: string;
      content: string;
      systemContext?: unknown;
    }>;
    expect(Math.min(...messages.map((m) => m.seq))).toBeGreaterThanOrEqual(40);
    expect(messages.find((m) => m.role === 'system')?.content).toBe(
      'Home moved · Laptop to Server',
    );
    // An ordinary visible message, not a hidden system reminder.
    const user = messages.find((m) => m.role === 'user');
    expect(user?.content).toBe('Recent conversation: user: hello');
    expect(user?.systemContext).toBeUndefined();
    expect(prompts[0]).not.toContain('<system-reminder>');

    // Nothing is carried into later messages.
    await daemon.pump.sendInput({ chatId, message: 'next', localId: 'L2' });
    expect(prompts[1]).not.toContain('Recent conversation');
  });

  it('sends no message when the user cleared the summary', async () => {
    const prompts: string[] = [];
    const { daemon, events, folder } = setup(okBackend(prompts));
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.specialThread.handOver(chatId, {
      nextSeq: 5,
      fromHostName: 'A',
      toHostName: 'B',
      message: '   ',
    });
    expect(prompts).toEqual([]);
    expect(
      events.filter((e) => e.type === 'chat.message').map((e) => (e as { role: string }).role),
    ).toEqual(['system']);
  });

  it('never lowers the numbering it already has', async () => {
    const { daemon, events, folder } = setup(okBackend([]));
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'a', localId: 'A' });
    const maxSeq = (): number =>
      Math.max(
        ...events.filter((e) => e.type === 'chat.message').map((e) => (e as { seq: number }).seq),
      );
    const before = maxSeq();
    await daemon.specialThread.handOver(chatId, {
      nextSeq: 1,
      fromHostName: 'A',
      toHostName: 'B',
      message: '',
    });
    expect(maxSeq()).toBeGreaterThan(before);
  });
});

describe('the host log and the server (spec/01 § Message log)', () => {
  const echo: SdkBackend = {
    async *run(opts): AsyncIterable<{ type: string; [k: string]: unknown }> {
      yield { type: 'assistant', content: `re:${opts.prompt}`, sessionId: 's' };
      yield { type: 'result', sessionId: 's' };
    },
  };

  it('says how far its own log reaches on every state frame', async () => {
    const { daemon, events, folder } = setup(echo);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.pump.sendInput({ chatId, message: 'a', localId: 'A' });
    const states = asServerSees(events).filter((e) => e.type === 'chat.state') as Array<{
      lastSeq?: number;
    }>;
    const last = states.at(-1)!.lastSeq;
    const messageSeqs = events
      .filter((e) => e.type === 'chat.message')
      .map((e) => (e as { seq: number }).seq);
    expect(last).toBeGreaterThanOrEqual(Math.max(...messageSeqs));
  });
});

describe('a message from one chat to another (submitInput)', () => {
  it('returns once an idle target has taken it, not when its turn is over', async () => {
    const b = boundaryBackend();
    const { daemon, folder } = setup(b.backend);
    const chatId = await daemon.spawner.spawn({ folder });

    let returned = false;
    const sending = daemon.admission
      .submitInput({ chatId, message: 'from another chat', localId: 'S1', origin: 'machine' })
      .then(() => {
        returned = true;
      });
    await tick(60);
    expect(b.prompts).toEqual(['An automatic message:\n\nfrom another chat']); // its turn started
    expect(returned).toBe(true); // and the sender is not waiting on it
    expect(daemon.chatState.get(chatId)?.activity).toBe('running');

    b.releaseNext();
    await sending;
    await tick(60);
    expect(daemon.chatState.get(chatId)?.activity).toBe('idle');
  });

  it('returns at once for a busy target, and the message reaches the agent next', async () => {
    const b = boundaryBackend();
    const { daemon, folder } = setup(b.backend);
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.pump.sendInput({ chatId, message: 'work', localId: 'L1' });
    await tick();

    await daemon.admission.submitInput({
      chatId,
      message: 'a word from the other chat',
      localId: 'S1',
      origin: 'machine',
    });
    expect(b.prompts).toEqual(['work']); // not run before the agent gets to it

    b.releaseNext();
    await vi.waitFor(() =>
      expect(b.prompts).toEqual([
        'work',
        'An automatic message arrived while you were working:\n\na word from the other chat',
      ]),
    );
  });

  it('labels a message from another chat for an idle agent with where it came from', async () => {
    const b = boundaryBackend();
    const { daemon, folder } = setup(b.backend);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.admission.submitInput({
      chatId,
      message: '[from Release notes; chat 01SENDER] the notes are ready',
      localId: 'S1',
      origin: 'machine',
    });
    await vi.waitFor(() =>
      expect(b.prompts).toEqual([
        'An automatic message (From: Release notes):\n\n[from Release notes; chat 01SENDER] the notes are ready',
      ]),
    );
  });

  it("gives the person's own message no label when the agent is idle", async () => {
    const b = boundaryBackend();
    const { daemon, folder } = setup(b.backend);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.admission.submitInput({ chatId, message: 'hello', localId: 'U1' });
    await vi.waitFor(() => expect(b.prompts).toEqual(['hello']));
  });

  it('refuses an unknown chat, as the caller must hear', async () => {
    const { daemon } = setup(boundaryBackend().backend);
    await expect(
      daemon.admission.submitInput({
        chatId: 'nope',
        message: 'x',
        localId: 'S1',
        origin: 'machine',
      }),
    ).rejects.toThrow();
  });

  it('is answered again, not run again, for a localId it already took', async () => {
    const b = boundaryBackend();
    const { daemon, folder } = setup(b.backend);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.admission.submitInput({
      chatId,
      message: 'once',
      localId: 'S1',
      origin: 'machine',
    });
    await daemon.admission.submitInput({
      chatId,
      message: 'once',
      localId: 'S1',
      origin: 'machine',
    });
    b.releaseNext();
    await tick(60);
    expect(b.prompts).toEqual(['An automatic message:\n\nonce']);
  });

  it("does not make the sender fail when the target's turn fails after it was taken", async () => {
    const failing: SdkBackend = {
      async *run(): AsyncIterable<{ type: string; [k: string]: unknown }> {
        await new Promise((r) => setTimeout(r, 20));
        throw new Error('the model fell over');
      },
    };
    const { daemon, folder } = setup(failing);
    const chatId = await daemon.spawner.spawn({ folder });
    await expect(
      daemon.admission.submitInput({ chatId, message: 'x', localId: 'S1', origin: 'machine' }),
    ).resolves.toBeUndefined();
    await tick(120); // the failure lands afterwards, on the chat, with nothing unhandled
  });
});
