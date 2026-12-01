// A host acknowledges an inbox position once the message it carried is accepted
// (`untilAccepted`). Accepted has to mean kept: if the host dies right after the
// acknowledgement, the message is in its own log, so the server's resend of the
// position (or a surface's redelivery) is recognised and the message runs once.

import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createClaudeSessionProbe } from '../src/history.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/sdkBackend.js';

const silent = pino({ level: 'silent' });

function boot(home: string, projectsRoot: string, turnDelayMs: number) {
  const sdk = createMockSdkBackend({ claudeProjectsRoot: projectsRoot, turnDelayMs });
  const events: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: sdk,
    sessionProbe: createClaudeSessionProbe({ claudeProjectsRoot: projectsRoot }),
    oauthAccessToken: 'tok',
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => 'chat-1',
  });
  return { daemon, sdk, events };
}

const onDisk = (home: string, chatId: string): string => {
  const p = join(home, 'chats', chatId, 'events.jsonl');
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
};

describe('accepting an inbox message', () => {
  it('has the message in the host log by the time it counts as accepted, running turn or queued behind one', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-accept-'));
    const folder = mkdtempSync(join(tmpdir(), 'patch-accept-folder-'));
    const projectsRoot = mkdtempSync(join(tmpdir(), 'patch-accept-projects-'));
    mkdirSync(folder, { recursive: true });
    const { daemon } = boot(home, projectsRoot, 400);
    const chatId = await daemon.spawnChat({ folder });

    await daemon.submitInput({ chatId, message: 'first message', localId: 'L1' });
    // The turn is still running; the host dies here. Its log is all a restart has.
    expect(onDisk(home, chatId)).toContain('"localId":"L1"');

    await daemon.submitInput({ chatId, message: 'queued behind it', localId: 'L2' });
    const log = onDisk(home, chatId);
    const meta = createMetaStore(home).read(chatId)!;
    const queuedDurably =
      log.includes('"localId":"L2"') ||
      (meta.pendingTurns ?? []).some((t) => (t as { localId?: string }).localId === 'L2');
    expect(queuedDurably).toBe(true);
  });

  it('a restarted host that is sent the same position again runs the message once', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-accept2-'));
    const folder = mkdtempSync(join(tmpdir(), 'patch-accept2-folder-'));
    const projectsRoot = mkdtempSync(join(tmpdir(), 'patch-accept2-projects-'));
    mkdirSync(folder, { recursive: true });
    const first = boot(home, projectsRoot, 0);
    const chatId = await first.daemon.spawnChat({ folder });
    await first.daemon.submitInput({ chatId, message: 'run me once', localId: 'L1' });
    // Crash between accept and apply: the inbox position was never recorded, so the
    // server sends it again to a host that starts from its log alone.
    const second = boot(home, projectsRoot, 0);
    await second.daemon.sendInput({ chatId, message: 'run me once', localId: 'L1' });
    const ran = [...first.events, ...second.events].filter(
      (e) => e.type === 'chat.message' && e.role === 'user' && e.content === 'run me once',
    );
    expect(ran).toHaveLength(1);
  });
});
