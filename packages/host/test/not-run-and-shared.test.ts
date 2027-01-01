// What the agent is told when an allowed request is not run, in each case the line has a reason for, and what
// identical requests share (spec/10 § Asking a person).

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { SensitiveCard, WireEvent } from '@patch/wire';
import { NOT_RUN, type PermissionLine } from '@patch/wire/access';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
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
const run = { method: 'POST', path: '/x', body: {}, restricted: false };

const daemons: Daemon[] = [];
afterEach(() => {
  for (const d of daemons.splice(0)) d.shutdown();
});

async function setup(inject: () => Promise<{ status: number; body: unknown }>) {
  const home = mkdtempSync(join(tmpdir(), 'patch-nr-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-nr-folder-')));
  const lines: PermissionLine[] = [];
  const injected: unknown[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (_e: WireEvent) => undefined,
    logger: pino({ level: 'silent' }),
    generateChatId: () => 'chat-1',
    permissionModeDefault: 'bypassPermissions',
  });
  daemons.push(daemon);
  daemon.permissions.setLate(
    new LateRuns({
      inject: (as, r) => {
        injected.push({ as, r });
        return inject();
      },
      say: () => undefined,
      record: (_c, _id, line) => void lines.push(line as unknown as PermissionLine),
      render: (id) => id,
      restrictedNow: () => false,
      cancel: () => undefined,
    }),
  );
  const chatId = await daemon.spawner.spawn({ folder });
  return { daemon, chatId, lines, injected };
}

/** Asked, the call gone, then allowed: what the chat was told. */
async function allowedLate(
  inject: () => Promise<{ status: number; body: unknown }>,
  kept: Partial<typeof run> & { aimed?: true } = {},
) {
  const t = await setup(inject);
  const left = new AbortController();
  void t.daemon.permissions.ask(t.chatId, 'ap-1', { card, run: { ...run, ...kept } }, left.signal);
  left.abort();
  t.daemon.permissions.respond({ requestId: 'ap-1', decision: 'approve', fromApp: true });
  await vi.waitFor(() => expect(t.lines).toHaveLength(1));
  return t;
}

describe('an allowed request that is not run', () => {
  it('input aimed at a picture is not sent, and says so', async () => {
    const inject = vi.fn(() => Promise.resolve({ status: 200, body: 'ok' }));
    const t = await allowedLate(inject, { aimed: true });
    expect(inject).not.toHaveBeenCalled();
    expect(t.lines[0]).toMatchObject({ outcome: 'allowed', ran: 'no', reason: NOT_RUN.aimed });
  });

  it('a device signed out before it ran says so', async () => {
    const t = await allowedLate(() =>
      Promise.resolve({ status: 401, body: { error: 'approval_signed_out' } }),
    );
    expect(t.lines[0]).toMatchObject({ ran: 'no', reason: NOT_RUN.signedOut });
  });

  it('a refusal carries its own words', async () => {
    const t = await allowedLate(() =>
      Promise.resolve({ status: 409, body: { message: 'The folder has moved' } }),
    );
    expect(t.lines[0]).toMatchObject({ ran: 'no', reason: 'The folder has moved' });
  });

  it('a run that did not finish may have run', async () => {
    const t = await allowedLate(() => Promise.resolve({ status: 504, body: {} }));
    expect(t.lines[0]).toMatchObject({ ran: 'unknown' });
    expect(t.lines[0]).not.toHaveProperty('reason');
  });

  it('a run that threw may have run', async () => {
    const t = await allowedLate(() => Promise.reject(new Error('socket closed')));
    expect(t.lines[0]).toMatchObject({ ran: 'unknown' });
  });
});

describe('identical requests', () => {
  it('share one card and one answer', async () => {
    const t = await setup(() => Promise.resolve({ status: 200, body: 'ok' }));
    const a = t.daemon.permissions.ask(t.chatId, 'ap-1', { card, run });
    const b = t.daemon.permissions.ask(t.chatId, 'ap-1', { card, run });
    expect(t.daemon.permissions.requestsFor(t.chatId)).toHaveLength(1);
    t.daemon.permissions.respond({ requestId: 'ap-1', decision: 'approve', fromApp: true });
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toMatchObject({ approve: true });
    expect(rb).toBe(ra);
    // Both were waiting, so the host ran nothing itself.
    expect(t.injected).toEqual([]);
  });

  it('are run once by the host when every call has gone', async () => {
    const t = await setup(() => Promise.resolve({ status: 200, body: 'ok' }));
    const one = new AbortController();
    const two = new AbortController();
    void t.daemon.permissions.ask(t.chatId, 'ap-1', { card, run }, one.signal);
    void t.daemon.permissions.ask(t.chatId, 'ap-1', { card, run }, two.signal);
    one.abort();
    // One call still waits: the card stays for it.
    expect(t.daemon.permissions.requestsFor(t.chatId)).toHaveLength(1);
    two.abort();
    t.daemon.permissions.respond({ requestId: 'ap-1', decision: 'approve', fromApp: true });
    await vi.waitFor(() => expect(t.lines).toHaveLength(1));
    expect(t.injected).toHaveLength(1);
  });
});
