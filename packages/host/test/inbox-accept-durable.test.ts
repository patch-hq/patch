// A host acknowledges an inbox position once the message it carried is accepted
// (`untilAccepted`). Accepted has to mean kept: if the host dies right after the
// acknowledgement, the message is in its own log, so the server's resend of the
// position (or a surface's redelivery) is recognised and the message runs once.

import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { messageUuid } from '../src/session/ledger.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createClaudeSessionProbe } from '../src/history.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

function boot(home: string, projectsRoot: string, turnDelayMs: number) {
  const sdk = createMockSdkBackend({ claudeProjectsRoot: projectsRoot, turnDelayMs });
  const events: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: withSessions(sdk),
    sessionProbe: createClaudeSessionProbe({ claudeProjectsRoot: projectsRoot }),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => 'chat-1',
  });
  return { daemon, sdk, events };
}

const onDisk = (home: string, chatId: string): string => {
  const p = join(home, 'chats', chatId, 'session.json');
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
};

describe('accepting an inbox message', () => {
  it('has the message in the host log by the time it counts as accepted', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-accept-'));
    const folder = mkdtempSync(join(tmpdir(), 'patch-accept-folder-'));
    const projectsRoot = mkdtempSync(join(tmpdir(), 'patch-accept-projects-'));
    mkdirSync(folder, { recursive: true });
    const { daemon } = boot(home, projectsRoot, 400);
    const chatId = await daemon.spawner.spawn({ folder });

    await daemon.admission.submitInput({ chatId, message: 'first message', localId: 'L1' });
    // The turn is still running; the host dies here. Its ledger is all a restart has.
    expect(onDisk(home, chatId)).toContain('"localId":"L1"');
  });

  it('a restarted host that is sent the same position again runs the message once', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-accept2-'));
    const folder = mkdtempSync(join(tmpdir(), 'patch-accept2-folder-'));
    const projectsRoot = mkdtempSync(join(tmpdir(), 'patch-accept2-projects-'));
    mkdirSync(folder, { recursive: true });
    const first = boot(home, projectsRoot, 0);
    const chatId = await first.daemon.spawner.spawn({ folder });
    await first.daemon.admission.submitInput({ chatId, message: 'run me once', localId: 'L1' });
    await vi.waitFor(() =>
      expect(first.events.some((e) => e.type === 'chat.message' && e.role === 'user')).toBe(true),
    );
    // Crash between accept and apply: the inbox position was never recorded, so the
    // server sends it again to a host that starts from its log alone.
    const second = boot(home, projectsRoot, 0);
    await second.daemon.intake.sendInput({ chatId, message: 'run me once', localId: 'L1' });
    const ran = [...first.events, ...second.events].filter(
      (e) => e.type === 'chat.message' && e.role === 'user' && e.content === 'run me once',
    );
    expect(ran).toHaveLength(1);
  });

  it('a restarted host acknowledges, and never runs, an id it holds only as an owed turn', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-accept3-'));
    const folder = mkdtempSync(join(tmpdir(), 'patch-accept3-folder-'));
    const projectsRoot = mkdtempSync(join(tmpdir(), 'patch-accept3-projects-'));
    mkdirSync(folder, { recursive: true });
    const first = boot(home, projectsRoot, 0);
    const chatId = await first.daemon.spawner.spawn({ folder });
    // Accepted, then the host died before the message reached the log: the owed
    // record is the only place the id lives.
    writeFileSync(
      join(home, 'chats', chatId, 'session.json'),
      JSON.stringify({
        entries: [
          {
            localId: 'L9',
            uuid: messageUuid('L9'),
            mode: 'normal',
            content: 'owed message',
            state: 'accepted',
            acceptedAt: 0,
            turn: {},
          },
        ],
      }),
    );
    const second = boot(home, projectsRoot, 0);
    await second.daemon.intake.sendInput({ chatId, message: 'owed message', localId: 'L9' });
    await vi.waitFor(() =>
      expect(second.events.some((e) => e.type === 'chat.message' && e.role === 'assistant')).toBe(
        true,
      ),
    );
    // The id was already in the ledger: the repeat ran it once and was acknowledged once.
    expect(
      second.events.filter((e) => e.type === 'chat.message' && e.content === 'owed message'),
    ).toHaveLength(1);
    expect(second.events.filter((e) => e.type === 'chat.input_ack')).toHaveLength(1);
  });
});
