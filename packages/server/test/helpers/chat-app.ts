import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { buildAll } from '../../src/app.js';
import { Registry } from '../../src/registry.js';
import { mirrorToRoster } from './roster-rows.js';
import { InProcessHostLink } from './in-process-host-link.js';

/** A built server with one signed-in surface and a stand-in host link, for route tests. */
export async function chatApp() {
  const dir = mkdtempSync(join(tmpdir(), 'patch-chat-app-'));
  const user = generateUserKeypair(() => new Uint8Array(32).fill(23));
  const registry = Registry.load(dir);
  registry.bootstrapAccount({ keypair: user });
  registry.upsertSurface({
    surfaceId: 'srf-1',
    surfaceKind: 'terminal',
    label: 'cli',
    issuedAt: 1,
  });
  const jwt = await mintSurfaceCredential({
    userPrivateKey: user.privateKey,
    surfaceId: 'srf-1',
    surfaceKind: 'terminal',
    label: 'cli',
  });
  const hostLink = new InProcessHostLink();
  const built = await buildAll({ logger: false, registry, hostLink, spawnErrorWaitMs: 50 });
  const headers = { authorization: `Bearer ${jwt}` };
  return {
    app: built.app,
    hostLink,
    chatRegistry: built.chatRegistry,
    store: built.store,
    mirror: () => mirrorToRoster(built.chatRegistry, built.store.roster),
    readMarks: built.readMarks,
    notificationLog: built.notificationLog,
    connections: built.connections,
    post: (url: string, payload: unknown) =>
      built.app.inject({ method: 'POST', url, headers, payload: payload as object }),
    get: (url: string) => built.app.inject({ method: 'GET', url, headers }),
    sent: (type: string) => hostLink.sent.filter((s) => s.event.type === type).map((s) => s.event),
    close: async () => {
      await built.app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
