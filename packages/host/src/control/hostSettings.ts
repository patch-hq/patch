import type { FastifyInstance } from 'fastify';
import type {
  ClaudeMcpOrigin,
  ClaudeMcpTarget,
  HostAccountEvent,
  HostBackend,
  HostInfoEvent,
} from '@patch/wire';
import { probeFolderAccess } from '../folderAccess.js';
import {
  backends,
  claudeMcpRemove,
  claudeMcpSave,
  componentInstall,
  componentRemove,
  folderAccess,
  foldersList,
  foldersAdd,
  foldersRemove,
  hostDescribe,
  hostUpdate,
  models,
} from '@patch/wire/control';
import { hostOnly } from './caller.js';
import { refuse } from './errors.js';
import type { RouteKit } from './kit.js';

/**
 * The host-scoped controls this host owns (spec/02 § Control IPC): the same
 * operations the `host.*` wire frames drive, reachable locally so the CLI on
 * this host needs no round trip through the server. The controls the SERVER
 * owns (mint a registration code, rename, revoke) are absent: they are HTTP.
 */
export interface HostControls {
  /** Same content as this host's `host.host` report. */
  describe: () => HostInfoEvent;
  claudeMcp: {
    save: (origin: ClaudeMcpOrigin, name: string, server: ClaudeMcpTarget) => Promise<void>;
    remove: (origin: ClaudeMcpOrigin, name: string) => Promise<void>;
  };
  folders: {
    snapshot: () => { roots: string[]; recent: string[] };
    add: (path: string) => void;
    remove: (path: string) => boolean;
  };
  backends: {
    list: () => HostBackend[];
    /** The shared accounts as this host sees them, with the usage it last read. */
    accounts: () => HostAccountEvent['accounts'];
  };
  /** This host's catalogue across its backends, with per-backend errors. */
  models: () => Promise<{
    models: { id: string; label: string; backend: string }[];
    errors?: { backend: string; message: string }[];
  }>;
  components: {
    install: (componentId: string) => void;
    remove: (componentId: string) => void;
  };
  /** Apply an available host update (spec/02 § Self-update). */
  update: () => Promise<{ applied: boolean; message: string; deferred?: boolean }>;
}

export interface HostSettingsDeps {
  host: HostControls;
  /** Invoked by POST /stop; the shutdown closure exists only after the control socket is up. */
  onShutdown: () => void;
}

/** Runs a host control that throws for input it refuses, answering that as a 400 with `code`. */
function refusing<T>(code: string, fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    throw refuse(400, code, err);
  }
}

async function refusingAsync<T>(code: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw refuse(400, code, err);
  }
}

export function registerHostSettings(
  app: FastifyInstance,
  kit: RouteKit,
  { host, onShutdown }: HostSettingsDeps,
): void {
  kit.cliRoute(app, folderAccess, () => probeFolderAccess());
  kit.cliRoute(app, hostDescribe, () => host.describe());
  kit.cliRoute(app, foldersList, () => host.folders.snapshot());

  kit.cliRoute(
    app,
    foldersAdd,
    ({ body: { path } }) => {
      // A root that is not a directory on THIS host would publish a picker entry whose every spawn fails.
      refusing('folder_invalid', () => host.folders.add(path));
      return { ok: true, ...host.folders.snapshot() };
    },
    hostOnly,
  );

  kit.cliRoute(
    app,
    foldersRemove,
    ({ body: { path } }) => {
      if (!host.folders.remove(path)) {
        throw refuse(404, 'folder_not_registered', `not a project root: ${path}`);
      }
      return { ok: true, ...host.folders.snapshot() };
    },
    hostOnly,
  );

  // Every chat in the server's scope starts what these write.
  kit.cliRoute(
    app,
    claudeMcpSave,
    async ({ body: { name, origin, server } }) => {
      await refusingAsync('claude_mcp_failed', () => host.claudeMcp.save(origin, name, server));
      return { ok: true };
    },
    hostOnly,
  );

  kit.cliRoute(
    app,
    claudeMcpRemove,
    async ({ body: { name, origin } }) => {
      await refusingAsync('claude_mcp_failed', () => host.claudeMcp.remove(origin, name));
      return { ok: true };
    },
    hostOnly,
  );

  kit.cliRoute(app, backends, () => ({
    backends: host.backends.list(),
    accounts: host.backends.accounts(),
  }));

  kit.cliRoute(app, models, () => host.models());

  for (const [entry, action] of [
    [componentInstall, 'install'],
    [componentRemove, 'remove'],
  ] as const) {
    kit.cliRoute(
      app,
      entry,
      ({ body: { componentId } }) => {
        refusing('component_not_offered', () => host.components[action](componentId));
        return { ok: true, components: host.describe().components };
      },
      hostOnly,
    );
  }

  // A host that knows of no newer build says so rather than reporting a no-op as an applied update.
  kit.cliRoute(
    app,
    hostUpdate,
    async ({ reply }) => {
      const result = await host.update();
      // Accepted, but held until this host's running turns finish.
      if (result.deferred) {
        return reply.code(202).send({ ok: true, deferred: true, message: result.message });
      }
      if (!result.applied) throw refuse(409, 'no_update_available', result.message);
      return { ok: true, message: result.message };
    },
    hostOnly,
  );

  app.post('/stop', async (req) => {
    hostOnly(req);
    // Reply first so the client gets a clean 200 before the process tears down.
    setImmediate(onShutdown);
    return { ok: true };
  });
}
