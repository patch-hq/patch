// spec/02 § Tools switched off: a job written by a chat with tools switched off starts chats with
// them off, and never on a host that would start them with every tool on.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pino from 'pino';
import type { WebSocket } from 'ws';
import type { WireEvent } from '@patch/wire';
import { HostInbox } from '../src/host-inbox.js';
import { wireFor } from '../src/jobs/build.js';
import { planFire, type PlanContext } from '../src/jobs/plan.js';
import { JobStore } from '../src/jobs/store.js';
import type { Job } from '../src/jobs/types.js';
import { defaultPromptText } from '../src/prompt-text.js';
import { EPOCH, newLink } from './host-link-fixture.js';

const silent = pino({ level: 'silent' });
const trigger = { type: 'cron', expression: '0 9 * * *' } as const;
const action = { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' } as const;

/** The frame a fire of `job` sends when its chat does not exist yet. */
function fired(job: Job): WireEvent {
  const ctx = {
    newId: () => 'c-new',
    nowMs: () => 0,
    autonomyPrompt: () => 'alone',
    defaultModel: () => undefined,
    append: { generation: () => 0, sharedChat: () => null },
    chatLive: () => false,
    chatHost: () => 'd1',
  } as unknown as PlanContext;
  const planned = planFire(ctx, job, { payload: {} }, 'cron', undefined, 'f1');
  if ('refused' in planned) throw new Error(planned.refused);
  return wireFor(planned.fire, { chatKnown: false, promptText: defaultPromptText });
}

describe('a job a chat with tools switched off wrote', () => {
  let dir: string;
  let store: JobStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-job-tools-off-'));
    store = new JobStore({ dataDir: dir, logger: silent, watch: false });
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('starts its chats with them off, whether it spawns or continues', () => {
    for (const type of ['spawn', 'continue'] as const) {
      const job = store.create({
        name: 'j',
        trigger,
        action: { ...action, type },
        disabledTools: ['Bash'],
      });
      expect(fired(job)).toMatchObject({ type: 'chat.spawn_request', disabledTools: ['Bash'] });
    }
  });

  it('keeps every list written to it, and no edit takes one away', () => {
    const { id } = store.create({ name: 'j', trigger, action, disabledTools: ['Bash'] });
    store.patch(id, { action: { ...action, prompt: 'other' }, disabledTools: ['Write'] });
    store.patch(id, { name: 'renamed', disabledTools: [] }, { person: true });
    expect(store.get(id)?.disabledTools).toEqual(['Bash', 'Write']);
  });

  it('leaves a person’s job with every tool', () => {
    const job = store.create({ name: 'j', trigger, action });
    expect(job).not.toHaveProperty('disabledTools');
    expect(fired(job)).not.toHaveProperty('disabledTools');
  });
});

describe('a chat to start with tools switched off', () => {
  const spawn: WireEvent = {
    type: 'chat.spawn_request',
    hostId: 'd1',
    folder: '/x',
    chatId: 'c1',
    prompt: 'go',
    localId: 'l1',
  };

  /** What a host on `protocol` is handed, and what the server says of it. */
  async function handed(protocol: number, event: WireEvent) {
    const got: WireEvent[] = [];
    const said: WireEvent[] = [];
    const link = newLink({ inbox: new HostInbox({ logger: silent }) });
    const socket = {
      OPEN: 1,
      readyState: 1,
      send: (text: string) => got.push((JSON.parse(text) as { event: WireEvent }).event),
      on: () => socket,
      once: () => socket,
      close: () => undefined,
      terminate: () => undefined,
      ping: () => undefined,
    };
    link.attach(socket as unknown as WebSocket, 'd1', { ...EPOCH, protocol });
    got.length = 0;
    link.onEvent((e) => void said.push(e));
    link.sendTo('d1', '_server', event);
    await new Promise((resolve) => setImmediate(resolve));
    link.close();
    return { got, said };
  }

  it('is never handed to a host that would switch them on, and says so', async () => {
    const off = { ...spawn, disabledTools: ['Bash'] } as WireEvent;
    expect((await handed(25, off)).got).toEqual([off]);
    const old = await handed(24, off);
    expect(old.got).toEqual([{ type: 'chat.report_seen_request', chatId: 'withheld' }]);
    expect(old.said).toContainEqual(
      expect.objectContaining({
        type: 'chat.error',
        chatId: 'c1',
        error: expect.objectContaining({ code: 'capability_unsupported' }),
      }),
    );
    expect((await handed(24, spawn)).got).toEqual([spawn]);
  });
});
