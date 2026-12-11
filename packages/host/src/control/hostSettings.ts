import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ClaudeMemoryEntry, HostAccountEvent, HostBackend, HostInfoEvent } from '@patch/wire';
import { probeFolderAccess } from '../folderAccess.js';
import { parseCli, refuse } from './errors.js';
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
  /** This host's Claude Code settings.json and memory entries (spec/02 § Claude Code settings). */
  claudeSettings: {
    snapshot: () => { settingsJson: string; memories: ClaudeMemoryEntry[] };
    /** Replace settings.json. Throws InvalidSettingsJsonError, named. */
    set: (text: string) => void;
    /** Throws InvalidMemoryRefError / MemoryNotFoundError, named. */
    deleteMemory: (project: string, file: string) => void;
  };
  /** Apply an available host update (spec/02 § Self-update). */
  update: () => Promise<{ applied: boolean; message: string; deferred?: boolean }>;
}

export interface HostSettingsDeps {
  host: HostControls;
  /** Invoked by POST /stop; the shutdown closure exists only after the control socket is up. */
  onShutdown: () => void;
}

const PathBody = z.object({ path: z.string().min(1) }).strict();
const ComponentBody = z.object({ componentId: z.string().min(1) }).strict();
const SettingsTextBody = z.object({ text: z.string() }).strict();
const MemoryBody = z.object({ project: z.string().min(1), file: z.string().min(1) }).strict();

/** Runs a host control that throws for input it refuses, answering that as a 400 with `code`. */
function refusing<T>(code: string, fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    throw refuse(400, code, err);
  }
}

export function registerHostSettings(
  app: FastifyInstance,
  _kit: RouteKit,
  { host, onShutdown }: HostSettingsDeps,
): void {
  app.get('/folder-access', async () => probeFolderAccess());
  app.get('/host', async () => host.describe());
  app.get('/folders', async () => host.folders.snapshot());

  app.post('/folders/add', async (req) => {
    const { path } = parseCli(PathBody, req.body);
    // A root that is not a directory on THIS host would publish a picker entry whose every spawn fails.
    refusing('folder_invalid', () => host.folders.add(path));
    return { ok: true, ...host.folders.snapshot() };
  });

  app.post('/folders/remove', async (req) => {
    const { path } = parseCli(PathBody, req.body);
    if (!host.folders.remove(path)) {
      throw refuse(404, 'folder_not_registered', `not a project root: ${path}`);
    }
    return { ok: true, ...host.folders.snapshot() };
  });

  app.get('/claude-settings', async () => host.claudeSettings.snapshot());

  app.post('/claude-settings', async (req) => {
    const { text } = parseCli(SettingsTextBody, req.body);
    refusing('claude_settings_invalid', () => host.claudeSettings.set(text));
    return { ok: true, ...host.claudeSettings.snapshot() };
  });

  app.post('/claude-settings/memory/delete', async (req) => {
    const { project, file } = parseCli(MemoryBody, req.body);
    refusing('claude_settings_invalid', () => host.claudeSettings.deleteMemory(project, file));
    return { ok: true, ...host.claudeSettings.snapshot() };
  });

  app.get('/backends', async () => ({
    backends: host.backends.list(),
    accounts: host.backends.accounts(),
  }));

  app.get('/models', async () => host.models());

  for (const action of ['install', 'remove'] as const) {
    app.post(`/components/${action}`, async (req) => {
      const { componentId } = parseCli(ComponentBody, req.body);
      refusing('component_not_offered', () => host.components[action](componentId));
      return { ok: true, components: host.describe().components };
    });
  }

  // A host that knows of no newer build says so rather than reporting a no-op as an applied update.
  app.post('/update', async (_req, reply) => {
    const result = await host.update();
    // Accepted, but held until this host's running turns finish.
    if (result.deferred)
      return reply.code(202).send({ ok: true, deferred: true, message: result.message });
    if (!result.applied) throw refuse(409, 'no_update_available', result.message);
    return { ok: true, message: result.message };
  });

  app.post('/stop', async () => {
    // Reply first so the client gets a clean 200 before the process tears down.
    setImmediate(onShutdown);
    return { ok: true };
  });
}
