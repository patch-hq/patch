// The control socket's host-scoped operations, and the socket itself: the same
// operations the `host.*` wire frames drive, so `patch` on this host needs no
// round trip through the server.

import { chmodSync, existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import type { WireEvent } from '@patch/wire';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { AcpRegistry } from './acpRegistry.js';
import type { ClaudeAccounts } from './accounts/claudeAccounts.js';
import type { CodexAccounts } from './codexAccounts.js';
import type { ComponentManager } from './components.js';
import type { BuildOptions } from './control.js';
import type { FolderRegistry } from './folders.js';
import type { HostInfoEvent } from '@patch/wire';
import { collectModels, LOCAL_FOLDER_POLICY, type HostOps } from './link/hostOps.js';
import type { ModelCatalog } from './modelCatalog.js';
import type { ModelEndpointRegistry } from './modelEndpoints.js';
import type { UpdateService } from './update/service.js';

export interface LocalHostControlsDeps {
  describe: () => HostInfoEvent;
  emit: (event: WireEvent) => void;
  folderRegistry: Pick<FolderRegistry, 'split'>;
  hostOps: HostOps;
  claudeSettingsSnapshot: NonNullable<BuildOptions['host']>['claudeSettings']['snapshot'];
  claudeAccounts: Pick<ClaudeAccounts, 'buildReport'>;
  modelCatalog: ModelCatalog;
  codexAccounts: CodexAccounts;
  modelEndpoints: ModelEndpointRegistry;
  acpRegistry: AcpRegistry;
  components: Pick<ComponentManager, 'install' | 'remove'>;
  selfUpdate: Pick<UpdateService, 'update'>;
  logger: Logger;
}

export function localHostControls(d: LocalHostControlsDeps): NonNullable<BuildOptions['host']> {
  const componentChange = (change: () => void): void => {
    change();
    d.emit(d.describe());
  };
  return {
    describe: d.describe,
    folders: {
      snapshot: () => d.folderRegistry.split(),
      add: (path) => d.hostOps.folders.add(path, d.emit, LOCAL_FOLDER_POLICY),
      remove: (path) => d.hostOps.folders.remove(path, d.emit, LOCAL_FOLDER_POLICY),
    },
    claudeSettings: {
      snapshot: d.claudeSettingsSnapshot,
      set: (text) => d.hostOps.claude.setSettings(text, d.emit),
      deleteMemory: (project, file) => d.hostOps.claude.deleteMemory(project, file, d.emit),
    },
    backends: {
      list: () => d.describe().backends,
      accounts: () => d.claudeAccounts.buildReport().accounts,
    },
    models: () =>
      collectModels({
        catalog: d.modelCatalog,
        codex: d.codexAccounts,
        endpoints: d.modelEndpoints,
        acp: d.acpRegistry,
      }),
    components: {
      install: (id) => componentChange(() => d.components.install(id)),
      remove: (id) => componentChange(() => d.components.remove(id)),
    },
    update: async () => {
      const result = await d.selfUpdate.update();
      // A refused apply (nothing newer, bad digest, bad signature) is reported with the reason.
      if (!result.applied && !result.deferred) {
        d.logger.warn({ reason: result.message }, 'host.update refused');
      }
      return result;
    },
  };
}

/** A Windows named pipe path (`\\.\pipe\name`), which lives in no directory. */
function isNamedPipe(socketPath: string): boolean {
  return socketPath.startsWith('\\\\.\\pipe\\');
}

/** Listen on the control socket, replacing a stale one; a path that is not a socket is never removed. */
export async function listenOnSocket(
  app: FastifyInstance,
  socketPath: string,
  logger: Logger,
): Promise<void> {
  // A Windows named pipe is not a file: nothing to create, unlink or chmod.
  const isFile = !isNamedPipe(socketPath);
  if (isFile) {
    const dir = dirname(socketPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    if (existsSync(socketPath)) {
      if (!statSync(socketPath).isSocket()) {
        throw new Error(`Refusing to remove non-socket file at ${socketPath}; resolve manually.`);
      }
      unlinkSync(socketPath);
    }
  }
  await app.listen({ path: socketPath });
  // Fastify's listen({path}) doesn't expose a mode.
  if (isFile) chmodSync(socketPath, 0o600);
  logger.info({ socket: socketPath }, 'patch-daemon control listening on UDS');
}
