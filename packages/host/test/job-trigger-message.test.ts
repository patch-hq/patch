// spec/08 § Action, spec/14 § Job trigger turn — a job's fire into an EXISTING
// chat (a `continue`/`message` action's later fire, as opposed to `spawn`'s own
// first prompt) is not something the user typed. The server's job dispatcher tells
// the host this via `chat.input.source.kind === 'job'` (index.ts), which
// becomes `SendInputOptions.jobTrigger` here; this suite drives `sendInput`
// the way index.ts does and reads the persisted `chat.message` back off the
// wire, the same shape a surface renders from.

import { refused } from './support/refused.js';
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatMessageEvent, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { chatInputToSendOptions } from '../src/sendOptions.js';
import { chatDirOf, createMetaStore } from '../src/meta.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });
const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));

type Env = { type: string; [k: string]: unknown };

function recordingBackend(): { backend: SdkBackend; prompts: string[] } {
  const prompts: string[] = [];
  const backend: SdkBackend = {
    async *run(opts): AsyncIterable<Env> {
      prompts.push(opts.prompt);
      yield { type: 'assistant', content: `reply:${opts.prompt}`, sessionId: 'sess' };
      yield { type: 'result', sessionId: 'sess' };
    },
  };
  return { backend, prompts };
}

function setup(backend: SdkBackend, home = mkdtempSync(join(tmpdir(), 'patch-jobtrigger-'))) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-jobtriggerfolder-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(backend),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => Date.now(),
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, metaStore, folder, events, home };
}

/** The persisted user-role `chat.message` frames for this chat, in order. */
function userMessages(events: WireEvent[], chatId: string): ChatMessageEvent[] {
  return events.filter(
    (e): e is ChatMessageEvent =>
      e.type === 'chat.message' && e.chatId === chatId && e.role === 'user',
  );
}

describe('job trigger turn (spec/08 § Action, spec/14 § Job trigger turn)', () => {
  it('an ordinary composer turn carries no jobTrigger', async () => {
    const { backend } = recordingBackend();
    const { daemon, folder, events } = setup(backend);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();

    await daemon.intake.sendInput({ chatId, message: 'plan the veg beds', localId: 'u1' });
    await tick();

    expect(userMessages(events, chatId).map((m) => m.jobTrigger)).toEqual([undefined]);
  });

  it("a job's fire into an EXISTING chat carries jobTrigger, even though it is not the chat's first turn", async () => {
    const { backend } = recordingBackend();
    const { daemon, folder, events } = setup(backend);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();

    // Turn 1: the user's own message — the chat is not fresh.
    await daemon.intake.sendInput({
      chatId,
      message: 'watch this bus route for me',
      localId: 'u1',
    });
    await tick();
    // Turn 2: the job dispatcher's `continue` action firing a later tick into
    // the SAME chat — exactly what index.ts does for `chat.input.source.kind
    // === 'job'`.
    await daemon.intake.sendInput({
      chatId,
      message: '{"route":"36","etaMinutes":4}',
      localId: 'j1',
      jobTrigger: true,
    });
    await tick();

    const msgs = userMessages(events, chatId);
    expect(msgs.map((m) => m.content)).toEqual([
      'watch this bus route for me',
      '{"route":"36","etaMinutes":4}',
    ]);
    expect(msgs[0]?.jobTrigger).toBeUndefined();
    expect(msgs[1]?.jobTrigger).toBe(true);
  });

  it('a webhook delivery is written as a typed line, and the job flag stays for older clients', async () => {
    const { backend } = recordingBackend();
    const { daemon, folder, events } = setup(backend);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    const event = { payload: { subject: 'Hi' }, webhook: { id: 'a', name: 'Phone' } };
    await daemon.intake.sendInput({
      chatId,
      message: 'Delivery updates',
      localId: 'j1',
      jobTrigger: true,
      job: { kind: 'job', jobId: 'job-1', name: 'Delivery updates', event },
    });
    await tick(60);
    const [msg] = userMessages(events, chatId);
    expect(msg?.jobTrigger).toBe(true);
    expect(msg?.line).toEqual({
      type: 'trigger',
      source: 'job',
      detail: 'Delivery updates',
      event,
      body: 'Delivery updates',
    });
  });

  it("a job's spawn prompt is its typed line, and the agent is told the autonomy prompt and the request around it", async () => {
    const { backend, prompts } = recordingBackend();
    const { daemon, folder, events } = setup(backend);
    const event = { payload: { subject: 'Hi' } };
    const chatId = await daemon.spawner.spawn({
      folder,
      prompt: 'Sort the parcels.',
      source: { kind: 'job', jobId: 'job-1', name: 'Parcels', autonomy: 'Work alone.', event },
    });
    await tick(80);
    const [msg] = userMessages(events, chatId);
    expect(msg).toMatchObject({
      content: 'Sort the parcels.',
      jobTrigger: true,
      line: { type: 'trigger', source: 'job', detail: 'Parcels', event, body: 'Sort the parcels.' },
    });
    expect(prompts[0]).toBe(
      `An automatic message (Parcels):\n\nWork alone.\n\nSort the parcels.\n\nTrigger event:\n\`\`\`json\n${JSON.stringify(event, null, 2)}\n\`\`\``,
    );
  });

  it('a jobTrigger fire that queues behind a running turn still carries it once it runs', async () => {
    const gates: Array<() => void> = [];
    const backend: SdkBackend = {
      async *run(opts): AsyncIterable<Env> {
        await new Promise<void>((resolve) => gates.push(resolve));
        yield { type: 'assistant', content: `reply:${opts.prompt}`, sessionId: 'sess' };
        yield { type: 'result', sessionId: 'sess' };
      },
    };
    const { daemon, folder, events } = setup(backend);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();

    const first = daemon.intake.sendInput({ chatId, message: 'from Tom', localId: 'u1' });
    await tick();
    const second = daemon.intake.sendInput({
      chatId,
      message: 'a later job tick',
      localId: 'j1',
      jobTrigger: true,
      source: { kind: 'job', jobId: 'job-1' },
    });
    await tick();
    gates.shift()?.();
    await tick(60);
    gates.shift()?.();
    await Promise.all([first, second]);
    await tick(60);

    const msgs = userMessages(events, chatId);
    expect(msgs.map((m) => m.content)).toEqual(['from Tom', 'a later job tick']);
    expect(msgs[0]?.jobTrigger).toBeUndefined();
    expect(msgs[1]?.jobTrigger).toBe(true);
  });

  it('a jobTrigger turn interrupted by a host restart is not re-sent: the chat shows Interrupted', async () => {
    const { backend } = recordingBackend();
    const { metaStore, folder } = setup(backend);

    const events: WireEvent[] = [];
    let turn = 0;
    const dying = new Daemon({
      hostId: 'd1',
      metaStore,
      sdkBackend: {
        async *run(opts): AsyncIterable<Env> {
          if (turn++ > 0) await new Promise<void>(() => {});
          yield { type: 'assistant', content: `reply:${opts.prompt}`, sessionId: 'sess' };
          yield { type: 'result', sessionId: 'sess' };
        },
        // This backend has no session to open: every turn fails for good, as the host that is dying would.
        openChatSession: () => Promise.reject(refused('the host is going down')),
      },
      ...withAvailability(fakeAccountService()),
      emit: () => {},
      logger: silent,
      now: () => Date.now(),
      generateChatId: () => 'chat-1',
    });
    const chatId = await dying.spawner.spawn({ folder });
    await tick();
    await dying.intake.sendInput({ chatId, message: 'watch this for me', localId: 'u1' });
    await tick();
    void dying.intake.sendInput({
      chatId,
      message: 'a job tick killed mid-turn',
      localId: 'j1',
      jobTrigger: true,
    });
    await tick(80);

    // On disk as owed, tagged jobTrigger — exactly like `origin`.
    const { entries } = JSON.parse(
      readFileSync(join(chatDirOf(metaStore, chatId), 'session.json'), 'utf8'),
    ) as { entries: Array<{ localId: string; turn: { jobTrigger?: boolean } }> };
    expect(entries.find((e) => e.localId === 'j1')?.turn.jobTrigger).toBe(true);

    const reborn = new Daemon({
      hostId: 'd1',
      metaStore,
      sdkBackend: withSessions(backend),
      ...withAvailability(fakeAccountService()),
      emit: (e) => events.push(e),
      logger: silent,
      now: () => Date.now(),
      generateChatId: () => 'chat-2',
    });
    reborn.startup.hydrate();
    await tick(200);

    // Nothing is re-sent, with a hidden reminder or otherwise (spec/12 §
    // Continue): the cut-off tick is reported as a fact and waits for Continue.
    expect(userMessages(events, chatId)).toHaveLength(0);
  });
});

describe('Pad delivery is system input', () => {
  it("chat.input with source.kind 'pad' becomes a jobTrigger turn that still counts as the user's activity", () => {
    const o = chatInputToSendOptions({
      type: 'chat.input',
      chatId: 'c',
      message: '[Pad] Tom sent 1 change',
      localId: 'l',
      source: { kind: 'pad', padId: 'p1' },
    });
    expect(o.jobTrigger).toBe(true);
    expect(o.fromUser).toBe(true);
  });
  it('an MCP app’s message is neither a bubble nor the user’s activity', () => {
    const source = { kind: 'mcp-app' as const, server: 'weather', tool: 'forecast' };
    const o = chatInputToSendOptions({
      type: 'chat.input',
      chatId: 'c',
      message: 'hello from the app',
      localId: 'l',
      source,
    });
    expect(o.jobTrigger).toBe(true);
    expect(o.panel).toEqual(source);
    expect(o.fromUser).toBeUndefined();
  });
  it('a job fire carries what its sender stamped on it', () => {
    const source = { kind: 'job' as const, jobId: 'j', name: 'Delivery updates', event: { a: 1 } };
    const o = chatInputToSendOptions({
      type: 'chat.input',
      chatId: 'c',
      message: 'x',
      localId: 'l',
      source,
    });
    expect(o.job).toEqual(source);
    expect(o.jobTrigger).toBe(true);
  });
  it('a job fire is still not the user', () => {
    const o = chatInputToSendOptions({
      type: 'chat.input',
      chatId: 'c',
      message: 'x',
      localId: 'l',
      source: { kind: 'job', jobId: 'j' },
    });
    expect(o.jobTrigger).toBe(true);
    expect(o.fromUser).toBeUndefined();
  });
  it("an agent's CLI send-to is not the user, so it does not move the chat", () => {
    const o = chatInputToSendOptions({
      type: 'chat.input',
      chatId: 'c',
      message: 'x',
      localId: 'l',
      origin: 'machine',
    });
    expect(o.fromUser).toBeUndefined();
    expect(o.origin).toBe('machine');
  });
  it('a surface send is the user', () => {
    const o = chatInputToSendOptions({
      type: 'chat.input',
      chatId: 'c',
      message: 'x',
      localId: 'l',
    });
    expect(o.fromUser).toBe(true);
  });
});
