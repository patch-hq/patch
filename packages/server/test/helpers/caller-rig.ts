import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  generateUserKeypair,
  mintDaemonKey,
  mintSurfaceCredential,
  type SurfaceKind,
} from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll, type BuildOptions } from '../../src/app.js';
import { Registry } from '../../src/registry.js';
import type { MoveService } from '../../src/server-move/service.js';
import { InProcessHostLink } from './in-process-host-link.js';

type ApiResponse = Extract<WireEvent, { type: 'patch.api.response' }>;

/**
 * A server with every optional route registered (the web app, the dev
 * diagnostics, the move routes), one account, and a way to call it as each
 * kind of caller: a surface of any kind, a host with its key, and a host
 * through its link's `patch.api.request` bridge.
 */
export async function callerRig(opts: Partial<BuildOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'patch-caller-'));
  const webDistDir = join(dir, 'web');
  mkdirSync(webDistDir);
  writeFileSync(join(webDistDir, 'index.html'), '<html></html>');
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir);
  const user = generateUserKeypair(() => new Uint8Array(32).fill(41));
  const registry = Registry.load(dataDir);
  registry.bootstrapAccount({ keypair: user });
  const hostLink = new InProcessHostLink();
  hostLink.takesInput = true;
  const diag = { PATCH_DEV_DIAG: '1', PATCH_JOBS_DIAG: '1' };
  const before = Object.fromEntries(Object.keys(diag).map((k) => [k, process.env[k]]));
  Object.assign(process.env, diag);
  const built = await buildAll({
    logger: false,
    registry,
    dataDir,
    hostLink,
    jobsWatch: false,
    hooksWatch: false,
    webDistDir,
    internalToken: 'i'.repeat(32),
    moves: {
      attach() {},
      hostConnected() {},
      record: () => null,
      endForRecovery() {},
    } as unknown as MoveService,
    ...opts,
  });
  let n = 0;

  const surface = async (surfaceKind: SurfaceKind, surfaceId = `srf-${surfaceKind}`) => {
    registry.upsertSurface({ surfaceId, surfaceKind, label: surfaceId, issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId,
      surfaceKind,
      label: surfaceId,
    });
    return { authorization: `Bearer ${jwt}` };
  };
  const host = async (hostId: string) => {
    const key = await mintDaemonKey({ userPrivateKey: user.privateKey, hostId, label: hostId });
    registry.setDaemonKey({
      hostId,
      publicKey: user.publicKey,
      issuedAt: Math.floor(Date.now() / 1000),
    });
    return { authorization: `Bearer ${key}` };
  };
  /** One `patch.api.request` from a host's link, and the answer sent back to it. `chatId` is the agent asking, as its host vouches. */
  const bridge = async (
    hostId: string,
    method: string,
    path: string,
    body?: unknown,
    chatId?: string,
    asking: { approvalId?: string; restricted?: true } = {},
  ): Promise<ApiResponse> => {
    const requestId = `r${++n}`;
    await hostLink.emit(
      {
        type: 'patch.api.request',
        requestId,
        method,
        path,
        body,
        ...(chatId === undefined ? {} : { chatId }),
        ...asking,
      } as WireEvent,
      hostId,
    );
    for (let i = 0; i < 300; i++) {
      const hit = hostLink.sent.find(
        (s) => s.event.type === 'patch.api.response' && s.event.requestId === requestId,
      );
      if (hit) return hit.event as ApiResponse;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`no patch.api.response for ${method} ${path}`);
  };

  return {
    ...built,
    hostLink,
    dataDir,
    user,
    surface,
    host,
    bridge,
    close: async () => {
      await built.app.close();
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
