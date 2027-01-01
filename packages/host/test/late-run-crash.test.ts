// A request a person allowed after its call had gone is run at most once, whichever point the host goes down at
// (spec/10 § Asking a person). Each test is a second host on the directory the first left.

import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { SensitiveCard, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { chatDirOf, createMetaStore } from '../src/meta.js';
import { LateRuns } from '../src/permission/late.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const card = {
  actionId: 'computer.stop',
  area: 'computers',
  title: 'Restart Patch',
  details: [],
  canAlways: true,
} as SensitiveCard;
const run = { method: 'POST', path: '/x', body: { a: 1 }, restricted: false };

const daemons: Daemon[] = [];
afterEach(() => {
  for (const d of daemons.splice(0)) d.shutdown();
});

/** A host on `home`, and what its late runs did. */
function host(home: string, inject: () => Promise<{ status: number; body: unknown }>) {
  const lines: Array<{ localId: string; text: string }> = [];
  const injected: unknown[] = [];
  const cancelled: string[] = [];
  const d = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (_e: WireEvent) => undefined,
    logger: pino({ level: 'silent' }),
    generateChatId: () => 'chat-1',
    permissionModeDefault: 'bypassPermissions',
  });
  daemons.push(d);
  d.permissions.setLate(
    new LateRuns({
      inject: (as, r) => {
        injected.push({ as, r });
        return inject();
      },
      say: () => undefined,
      record: (_chatId, localId, line) => void lines.push({ localId, text: line.body }),
      render: (id) => id,
      restrictedNow: () => false,
      cancel: (id) => void cancelled.push(id),
    }),
  );
  return { d, lines, injected, cancelled };
}

async function firstHost(inject: () => Promise<{ status: number; body: unknown }>) {
  const home = mkdtempSync(join(tmpdir(), 'patch-late-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-late-folder-')));
  const first = host(home, inject);
  const chatId = await first.d.spawner.spawn({ folder });
  const left = new AbortController();
  void first.d.permissions.ask(chatId, 'ap-1', { card, run }, left.signal);
  left.abort();
  const file = () => join(chatDirOf(createMetaStore(home), chatId), 'open-requests.json');
  const kept = () =>
    JSON.parse(readFileSync(file(), 'utf8')) as { requests: Array<Record<string, unknown>> };
  const second = (inject2: () => Promise<{ status: number; body: unknown }>) => {
    const h = host(home, inject2);
    h.d.startup.hydrate();
    return h;
  };
  return { first, chatId, kept, second, file };
}

const never = () => new Promise<never>(() => undefined);
const done = () => Promise.resolve({ status: 200, body: 'did it' });

describe('a request allowed after its call went, and the host goes down', () => {
  it('before anyone answers: the card is back, and answering it runs it once', async () => {
    const t = await firstHost(done);
    expect(t.kept().requests[0]).toMatchObject({ run });
    const { d, injected, lines } = t.second(done);
    expect(d.permissions.snapshot()).toHaveLength(1);
    d.permissions.respond({ requestId: 'ap-1', decision: 'approve', fromApp: true });
    await vi.waitFor(() => expect(lines).toHaveLength(1));
    expect(injected).toHaveLength(1);
    expect(lines[0]!.localId).toBe('permission:ap-1');
  });

  it('after the answer was kept and before the run began: the next host runs it, once', async () => {
    const t = await firstHost(done);
    // This host goes down between the two writes: the answer is kept and the run is not marked.
    t.first.d.permissions.setLate({ settle: never, ended: never } as unknown as LateRuns);
    t.first.d.permissions.respond({ requestId: 'ap-1', decision: 'approve', fromApp: true });
    expect(t.kept().requests[0]).toMatchObject({ answer: { approve: true } });
    expect(t.kept().requests[0]).not.toHaveProperty('running');
    const { injected, lines, d } = t.second(done);
    await vi.waitFor(() => expect(lines).toHaveLength(1));
    expect(injected).toHaveLength(1);
    expect(d.permissions.snapshot()).toEqual([]);
    expect(lines[0]!.text).toBe('agent.permission-ran');
  });

  it('while it ran: the next host says it may have run and does not run it again', async () => {
    const t = await firstHost(never);
    t.first.d.permissions.respond({ requestId: 'ap-1', decision: 'approve', fromApp: true });
    await vi.waitFor(() => expect(t.first.injected).toHaveLength(1));
    expect(t.kept().requests[0]).toMatchObject({ running: true });
    const { injected, lines } = t.second(done);
    await vi.waitFor(() => expect(lines).toHaveLength(1));
    expect(injected).toEqual([]);
    expect(lines[0]).toEqual({ localId: 'permission:ap-1', text: 'agent.permission-unknown' });
  });

  it('after the chat was told and before the record went: the same id on the line, and no run', async () => {
    let finish: (() => void) | undefined;
    const t = await firstHost(
      () => new Promise((resolve) => (finish = () => resolve({ status: 200, body: 'ok' }))),
    );
    t.first.d.permissions.respond({ requestId: 'ap-1', decision: 'approve', fromApp: true });
    await vi.waitFor(() => expect(finish).toBeDefined());
    // The record a crash just after the chat was told would have left: still marked as running.
    const left = JSON.stringify(t.kept());
    finish!();
    await vi.waitFor(() => expect(t.first.lines).toHaveLength(1));
    writeFileSync(t.file(), left);
    const { injected, lines } = t.second(done);
    await vi.waitFor(() => expect(lines).toHaveLength(1));
    expect(injected).toEqual([]);
    // The chat's own duplicate guard drops a line whose id it already holds.
    expect(lines[0]!.localId).toBe(t.first.lines[0]!.localId);
  });

  it('a denial is told once, and nothing runs', async () => {
    const t = await firstHost(done);
    t.first.d.permissions.respond({ requestId: 'ap-1', decision: 'deny', fromApp: true });
    await vi.waitFor(() => expect(t.first.lines).toHaveLength(1));
    expect(t.first.injected).toEqual([]);
    expect(t.first.lines[0]!.text).toBe('agent.permission-denied');
  });

  it('is never run when the person answers the same card twice', async () => {
    const t = await firstHost(done);
    for (let i = 0; i < 2; i++) {
      t.first.d.permissions.respond({ requestId: 'ap-1', decision: 'approve', fromApp: true });
    }
    await vi.waitFor(() => expect(t.first.lines).toHaveLength(1));
    expect(t.first.injected).toHaveLength(1);
  });
});
