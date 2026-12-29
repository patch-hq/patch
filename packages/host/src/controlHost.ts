// The control socket's host-scoped operations, and the socket itself: the same
// operations the `host.*` wire frames drive, so `patch` on this host needs no
// round trip through the server.

import { chmodSync, existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import type { WireEvent } from '@patch/wire';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { ClaudeAccounts } from './accounts/claudeAccounts.js';
import type { ComponentManager } from './components.js';
import type { HostControls } from './control/hostSettings.js';
import type { FolderRegistry } from './folders.js';
import type { HostInfoEvent } from '@patch/wire';
import { LOCAL_FOLDER_POLICY, type HostOps } from './link/hostOps.js';
import type { ModelCatalog } from './modelCatalog.js';
import type { UpdateService } from './update/service.js';

export interface LocalHostControlsDeps {
  describe: () => HostInfoEvent;
  emit: (event: WireEvent) => void;
  folderRegistry: Pick<FolderRegistry, 'split'>;
  hostOps: HostOps;
  claudeAccounts: Pick<ClaudeAccounts, 'buildReport'>;
  modelCatalog: ModelCatalog;
  components: Pick<ComponentManager, 'install' | 'remove'>;
  selfUpdate: Pick<UpdateService, 'update' | 'updateFor' | 'owes'>;
  logger: Logger;
}

export function localHostControls(d: LocalHostControlsDeps): HostControls {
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
    claudeMcp: {
      file: (origin) => d.hostOps.claudeMcp.file(origin),
      save: (origin, name, server) => d.hostOps.claudeMcp.save(origin, name, server),
      remove: (origin, name) => d.hostOps.claudeMcp.remove(origin, name),
    },
    backends: {
      list: () => d.describe().backends,
      accounts: () => d.claudeAccounts.buildReport().accounts,
    },
    models: () => d.modelCatalog.read(),
    components: {
      install: (id) => componentChange(() => d.components.install(id)),
      remove: (id) => componentChange(() => d.components.remove(id)),
    },
    owesUpdate: (chatId) => d.selfUpdate.owes(chatId),
    update: async (forChat) => {
      const result = await (forChat === undefined
        ? d.selfUpdate.update()
        : d.selfUpdate.updateFor(forChat));
      // A refused apply (nothing newer, bad digest, bad signature) is reported with the reason.
      if (!result.applied && !result.deferred) {
        d.logger.warn({ reason: result.message }, 'host.update refused');
      }
      return result;
    },
  };
}

/** A Windows named pipe path (`\\\\.\\pipe\\name`), which lives in no directory. */
const isNamedPipe = (socketPath: string): boolean => socketPath.startsWith('\\\\.\\pipe\\');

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
