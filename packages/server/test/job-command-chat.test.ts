// spec/08 § Whose command it is: a job's command runs as the chat that last wrote it, and never on a
// host that would run it as itself.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pino from 'pino';
import type { WebSocket } from 'ws';
import { COMMAND_CHAT_PROTOCOL, type WireEvent } from '@patch/wire';
import { HostInbox } from '../src/host-inbox.js';
import { wireFor } from '../src/jobs/build.js';
import { planFire, type PlanContext } from '../src/jobs/plan.js';
import { JobStore } from '../src/jobs/store.js';
import type { Job } from '../src/jobs/types.js';
import { defaultPromptText } from '../src/prompt-text.js';
import { EPOCH, newLink } from './host-link-fixture.js';

const silent = pino({ level: 'silent' });
const trigger = { type: 'cron', expression: '0 9 * * *' } as const;
const action = { type: 'script', hostId: 'd1', folder: '/x', command: 'patch chats list' } as const;

function fired(job: Job): WireEvent {
  const ctx = {
    newId: () => 'n',
    nowMs: () => 0,
    autonomyPrompt: () => '',
  } as unknown as PlanContext;
  const planned = planFire(ctx, job, { payload: {} }, 'cron', undefined, 'f1');
  if ('refused' in planned) throw new Error(planned.refused);
  return wireFor(planned.fire, { chatKnown: false, promptText: defaultPromptText });
}

describe('a job’s command', () => {
  let dir: string;
  let store: JobStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-job-command-'));
    store = new JobStore({ dataDir: dir, logger: silent, watch: false });
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('runs as the last chat that wrote it, and stays so when a person edits the job', () => {
    const { id } = store.create({ name: 'j', trigger, action, commandChatId: 'c1' });
    store.patch(id, { action, commandChatId: 'c2', restricted: true });
    store.patch(id, { action: { ...action, command: 'true' } }, { person: true });
    expect(fired(store.get(id)!)).toMatchObject({ runAs: { chatId: 'c2', restricted: true } });
  });

  it('runs as the host’s person when only a person wrote it', () => {
    expect(fired(store.create({ name: 'j', trigger, action }))).not.toHaveProperty('runAs');
  });

  it('is not handed to a host that would run a chat’s command as itself, and the run says so', async () => {
    const event = {
      type: 'job.exec_request',
      ...{ hostId: 'd1', jobId: 'j1', fireId: 'f1', folder: '/x', command: 'true', timeoutMs: 1 },
    } as const;
    const handed = async (protocol: number, sent: WireEvent) => {
      const got: string[] = [];
      const said: WireEvent[] = [];
      const link = newLink({ inbox: new HostInbox({ logger: silent }) });
      const socket = {
        ...{ OPEN: 1, readyState: 1, send: (text: string) => got.push(text) },
        ...{ on: () => socket, once: () => socket, close: () => undefined },
        ...{ terminate: () => undefined, ping: () => undefined },
      };
      link.attach(socket as unknown as WebSocket, 'd1', { ...EPOCH, protocol });
      link.onEvent((e) => void said.push(e));
      link.sendTo('d1', '_server', sent);
      await new Promise((resolve) => setImmediate(resolve));
      link.close();
      return {
        sent: got.some((text) => text.includes('job.exec_request')),
        result: said.find((e) => e.type === 'job.exec_result'),
      };
    };
    const chats = { ...event, runAs: { chatId: 'c1' } };
    const old = COMMAND_CHAT_PROTOCOL - 1;
    expect(await handed(COMMAND_CHAT_PROTOCOL, chats)).toEqual({ sent: true, result: undefined });
    expect(await handed(old, event)).toEqual({ sent: true, result: undefined });
    const refused = await handed(old, chats);
    expect(refused.sent).toBe(false);
    expect(refused.result).toMatchObject({ jobId: 'j1', fireId: 'f1', ok: false });
  });
});
