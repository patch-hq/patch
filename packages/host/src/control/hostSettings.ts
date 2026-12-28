import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  ClaudeMcpOrigin,
  ClaudeMcpTarget,
  HostAccountEvent,
  HostBackend,
  HostInfoEvent,
} from '@patch/wire';
import type { Daemon } from '../chatRunner.js';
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
import { expandHome } from '../expandHome.js';
import { pinFolder, unmoved } from '../permission/folder.js';
import { callerOf } from './caller.js';
import { refuse } from './errors.js';
import { hostStop } from './hostRoutes.js';
import { asks, open, type RouteKit } from './kit.js';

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
  /** Apply an available host update (spec/02 § Self-update), for the chat that was allowed it or for a person. */
  update: (forChat?: string) => Promise<{ applied: boolean; message: string; deferred?: boolean }>;
  /** The update `chatId` was allowed is still to come, or it has yet to hear how it went. */
  owesUpdate: (chatId: string) => boolean;
}

/** A header an MCP server is started with is named on a card and never shown. */
const HEADER_FLAGS = new Set(['--header', '-H']);

/** What a saved server runs, as a person reads it before allowing it. */
export function mcpServerWords(server: ClaudeMcpTarget): { command: string; environment?: string } {
  if ('url' in server) return { command: server.url };
  const args = server.args.map((arg, i) => {
    const joined = /^--header=/.test(arg);
    if (!joined && !HEADER_FLAGS.has(server.args[i - 1] ?? '')) return arg;
    const name = (joined ? arg.slice('--header='.length) : arg).split(':')[0]!.trim();
    return `${joined ? '--header=' : ''}${name} (value hidden)`;
  });
  const environment = Object.entries(server.env).map(([key, value]) => `${key}=${value}`);
  return {
    command: [server.command, ...args].join(' '),
    ...(environment.length > 0 ? { environment: environment.join('\n') } : {}),
  };
}

export interface HostSettingsDeps {
  host: HostControls;
  daemon: Daemon;
  /** Invoked by POST /stop; the shutdown closure exists only after the control socket is up. */
  onShutdown: (askedBy?: string) => void;
}

/** The chat that asked; undefined for a person's own terminal. */
function askingChatOf(req: FastifyRequest): string | undefined {
  const caller = callerOf(req);
  return caller.kind === 'chat' ? caller.chatId : undefined;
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
  { host, daemon, onShutdown }: HostSettingsDeps,
): void {
  kit.cliRoute(
    app,
    folderAccess,
    open(() => probeFolderAccess()),
  );
  kit.cliRoute(
    app,
    hostDescribe,
    open(() => host.describe()),
  );
  kit.cliRoute(
    app,
    foldersList,
    open(() => host.folders.snapshot()),
  );

  kit.cliRoute(
    app,
    foldersAdd,
    asks(({ body: { path } }) => {
      // A root that is not a directory on THIS host would publish a picker entry whose every spawn fails.
      const folder = refusing('folder_invalid', () => pinFolder(path));
      return {
        uses: [
          {
            action: 'computer.folders',
            subject: { computer: daemon.hostId, folder: folder.path, op: 'add' },
          },
        ],
        value: { op: 'add', folder },
        run: () => {
          host.folders.add(unmoved(folder));
          return { ok: true, ...host.folders.snapshot() };
        },
      };
    }),
  );

  kit.cliRoute(
    app,
    foldersRemove,
    asks(({ body }) => {
      const folder = expandHome(body.path);
      return {
        uses: [
          {
            action: 'computer.folders',
            subject: { computer: daemon.hostId, folder, op: 'remove' },
          },
        ],
        value: { op: 'remove', folder },
        run: () => {
          if (!host.folders.remove(folder)) {
            throw refuse(404, 'folder_not_registered', `not a project root: ${folder}`);
          }
          return { ok: true, ...host.folders.snapshot() };
        },
      };
    }),
  );

  // Every chat in the server's scope starts what these write.
  kit.cliRoute(
    app,
    claudeMcpSave,
    asks(({ body: { name, origin, server } }) => ({
      uses: [
        {
          action: 'computer.mcp',
          subject: {
            computer: daemon.hostId,
            server: name,
            op: 'save',
            ...(origin.folder !== undefined ? { folder: origin.folder } : {}),
            ...mcpServerWords(server),
          },
        },
      ],
      value: { op: 'save', name, origin, server },
      run: async () => {
        await refusingAsync('claude_mcp_failed', () => host.claudeMcp.save(origin, name, server));
        return { ok: true };
      },
    })),
  );

  kit.cliRoute(
    app,
    claudeMcpRemove,
    asks(({ body: { name, origin } }) => ({
      uses: [
        {
          action: 'computer.mcp',
          subject: {
            computer: daemon.hostId,
            server: name,
            op: 'remove',
            ...(origin.folder !== undefined ? { folder: origin.folder } : {}),
          },
        },
      ],
      value: { op: 'remove', name, origin },
      run: async () => {
        await refusingAsync('claude_mcp_failed', () => host.claudeMcp.remove(origin, name));
        return { ok: true };
      },
    })),
  );

  kit.cliRoute(
    app,
    backends,
    open(() => ({ backends: host.backends.list(), accounts: host.backends.accounts() })),
  );

  kit.cliRoute(
    app,
    models,
    open(() => host.models()),
  );

  for (const [entry, op] of [
    [componentInstall, 'install'],
    [componentRemove, 'remove'],
  ] as const) {
    kit.cliRoute(
      app,
      entry,
      asks(({ body: { componentId } }) => ({
        uses: [
          {
            action: 'computer.components',
            subject: { computer: daemon.hostId, component: componentId, op },
          },
        ],
        value: { op, componentId },
        run: () => {
          refusing('component_not_offered', () => host.components[op](componentId));
          return { ok: true, components: host.describe().components };
        },
      })),
    );
  }

  // A host that knows of no newer build says so rather than reporting a no-op as an applied update.
  kit.cliRoute(
    app,
    hostUpdate,
    asks(({ req, reply }) => {
      const chatId = askingChatOf(req);
      const isAllowed = chatId !== undefined && host.owesUpdate(chatId);
      return {
        uses: isAllowed
          ? []
          : [{ action: 'computer.update', subject: { computer: daemon.hostId } }],
        value: 'update',
        run: async () => {
          const result = await host.update(chatId);
          // Accepted, but held until this host's running turns finish.
          if (result.deferred) {
            void reply.code(202);
            return { ok: true, deferred: true, message: result.message };
          }
          if (!result.applied) throw refuse(409, 'no_update_available', result.message);
          return { ok: true, message: result.message };
        },
      };
    }),
  );

  kit.cliRoute(
    app,
    hostStop,
    asks(({ req }) => ({
      uses: [{ action: 'computer.stop', subject: { computer: daemon.hostId } }],
      value: 'stop',
      run: () => {
        // Reply first so the client gets a clean 200 before the process tears down.
        setImmediate(() => onShutdown(askingChatOf(req)));
        return { ok: true };
      },
    })),
  );
}
