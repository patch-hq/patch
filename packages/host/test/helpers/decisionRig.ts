// A host with one chat and the control routes, for the tests of decision cards.

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../../src/chatRunner.js';
import { buildControl } from '../../src/control/app.js';
import { createMetaStore } from '../../src/meta.js';
import { createMockSdkBackend } from '../../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../../src/testingAccountService.js';
import { chatAuth, testControlDeps } from './controlDeps.js';

export const AUTH = { authorization: 'Bearer local-secret' };
export const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export async function setup(over: { agentsCanCall?: () => boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-decide-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-decide-f-')));
  const events: WireEvent[] = [];
  const wire: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
  });
  const chatId = await daemon.spawner.spawn({ folder });
  const published: string[] = [];
  const app = await buildControl(
    testControlDeps({
      localKey: 'local-secret',
      daemon,
      emitWire: (e: WireEvent) => wire.push(e),
      ...over,
      publishArtifact: async (req: { chatId: string; artifactId: string; path: string }) => {
        published.push(req.path);
        return { url: `/api/chats/${req.chatId}/artifact/${req.artifactId}` };
      },
    }),
  );
  const post = (cards: unknown[]) =>
    app.inject({
      method: 'POST',
      url: '/internal/decide',
      headers: chatAuth(chatId),
      payload: { cards },
    });
  return { app, daemon, chatId, folder, events, wire, published, post, home };
}
