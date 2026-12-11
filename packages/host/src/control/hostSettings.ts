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

export function registerHostSettings(
  app: FastifyInstance,
  _kit: RouteKit,
  deps: HostSettingsDeps,
): void {
  app.get('/folder-access', async () => probeFolderAccess());

  app.get('/host', async () => {
    const { host } = deps;
    return host.describe();
  });

  // GET /folders — this host's folder registry.
  app.get('/folders', async () => {
    const { host } = deps;
    return host.folders.snapshot();
  });

  // POST /folders/add — designate a project root.
  app.post('/folders/add', async (req) => {
    const { host } = deps;
    const { path } = parseCli(PathBody, req.body);
    try {
      host.folders.add(path);
    } catch (err) {
      // A root that is not a directory on THIS host would publish a picker
      // entry whose every spawn fails. Refused with the offending value named.
      throw refuse(400, 'folder_invalid', err);
    }
    return { ok: true, ...host.folders.snapshot() };
  });

  // POST /folders/remove — drop a designated project root.
  app.post('/folders/remove', async (req) => {
    const { host } = deps;
    const { path } = parseCli(PathBody, req.body);
    if (!host.folders.remove(path)) {
      throw refuse(404, 'folder_not_registered', `not a project root: ${path}`);
    }
    return { ok: true, ...host.folders.snapshot() };
  });

  // GET /claude-settings — this host's Claude Code settings.json + memory entries.
  app.get('/claude-settings', async () => deps.host.claudeSettings.snapshot());

  // POST /claude-settings — replace this host's settings.json (spec/02 §
  // Claude Code settings). Text that is not a JSON object is refused.
  app.post('/claude-settings', async (req) => {
    const { host } = deps;
    const { text } = parseCli(z.object({ text: z.string() }).strict(), req.body);
    try {
      host.claudeSettings.set(text);
    } catch (err) {
      throw refuse(400, 'claude_settings_invalid', err);
    }
    return { ok: true, ...host.claudeSettings.snapshot() };
  });

  // POST /claude-settings/memory/delete — remove one memory entry.
  app.post('/claude-settings/memory/delete', async (req) => {
    const { host } = deps;
    const { project, file } = parseCli(
      z.object({ project: z.string().min(1), file: z.string().min(1) }).strict(),
      req.body,
    );
    try {
      host.claudeSettings.deleteMemory(project, file);
    } catch (err) {
      throw refuse(400, 'claude_settings_invalid', err);
    }
    return { ok: true, ...host.claudeSettings.snapshot() };
  });

  // GET /backends — each backend's version and this host's view of the shared accounts.
  app.get('/backends', async () => ({
    backends: deps.host.backends.list(),
    accounts: deps.host.backends.accounts(),
  }));

  // GET /models — this host's catalogue across its backends. A backend that
  // failed to answer is reported in `errors` ALONGSIDE the models that did
  // resolve — never silently dropped.
  app.get('/models', async () => deps.host.models());

  // POST /components/install, /components/remove — an optional component.
  for (const action of ['install', 'remove'] as const) {
    app.post(`/components/${action}`, async (req) => {
      const { host } = deps;
      const { componentId } = parseCli(ComponentBody, req.body);
      try {
        host.components[action](componentId);
      } catch (err) {
        throw refuse(400, 'component_not_offered', err);
      }
      return { ok: true, components: host.describe().components };
    });
  }

  // POST /update — apply an available host update. A host that knows of no
  // newer build says so rather than reporting a no-op as an applied update.
  app.post('/update', async (_req, reply) => {
    const result = await deps.host.update();
    // Accepted, but held until this host's running turns finish.
    if (result.deferred)
      return reply.code(202).send({ ok: true, deferred: true, message: result.message });
    if (!result.applied) throw refuse(409, 'no_update_available', result.message);
    return { ok: true, message: result.message };
  });

  // POST /stop — shut the host down.
  app.post('/stop', async () => {
    // Reply first, then trigger shutdown on the next tick so the client gets
    // a clean 200 before the process tears down.
    setImmediate(() => deps.onShutdown());
    return { ok: true };
  });
}
