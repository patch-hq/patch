// Host files (spec/02 § Files, spec/03 § Files): one request, one response,
// whichever of the thirteen ops it is. Every outcome — success or a typed refusal
// — goes back as exactly one `patch.host_files.response`.

import { homedir } from 'node:os';
import type { Logger } from 'pino';
import type {
  HostFileChange,
  PatchHostFilesRequestEvent,
  PatchHostFilesResponseEvent,
  WireEvent,
} from '@patch/wire';
import { asJudged, atRealPath, resolveForAgent } from './agentPath.js';
import { HostFileError, requireCanonical } from './errors.js';
import { head, status, STATUS_MAX_PATHS } from './git.js';
import * as ops from './ops.js';
import { places } from './places.js';

export interface HostFilesDeps {
  /** Where a path-less `list` starts. The host user's home directory. */
  home?: string;
  /** The folder whose key files no agent reaches. */
  patchHome: string;
  /** The host's project folders, most recently used first, offered as places. */
  projects: () => readonly string[];
  /** The agent-change list, newest first. */
  recentChanges: () => readonly HostFileChange[];
  /** A create, write, rename, mkdir or delete landed on `path`. */
  changed: (path: string, version?: string) => void;
  /** A user save replaced `before` with `after` at `path`. */
  saved: (path: string, before: string, after: string) => void;
}

type Ok = Omit<PatchHostFilesResponseEvent, 'type' | 'requestId' | 'hostId' | 'ok' | 'error'>;

async function run(event: PatchHostFilesRequestEvent, deps: HostFilesDeps): Promise<Ok> {
  const { op } = event;
  if (op === 'places') {
    const home = deps.home ?? homedir();
    return { home, places: await places(home, deps.projects()) };
  }
  if (op === 'recent') return { changes: [...deps.recentChanges()] };
  if (event.forAgent === 'resolve') return await resolveForAgent(event, deps);
  if (event.forAgent === 'run') await atRealPath(event, deps);
  if (op === 'list' && event.path === undefined) return ops.list(deps.home ?? homedir());
  const path = requireCanonical(event.path);
  const reach = event.forAgent === 'run' ? asJudged : ops.byName;
  switch (op) {
    case 'list':
      return ops.list(path, reach);
    case 'read':
      return ops.read(path, reach);
    case 'raw':
      return ops.readRaw(path, reach);
    case 'tail':
      if (event.tailBytes === undefined) {
        throw new HostFileError('path_invalid', 'tail needs tailBytes');
      }
      return ops.tail(path, event.tailBytes, reach);
    case 'head':
      return { path, ...(await head(path, reach)) };
    case 'status':
      return reach.within(path, path, async (at) => ({
        path,
        ...(await status(path, STATUS_MAX_PATHS, at)),
      }));
    case 'write': {
      if (event.content === undefined || event.baseVersion === undefined) {
        throw new HostFileError('path_invalid', 'a write needs content and baseVersion');
      }
      const { before, ...written } = await ops.write(path, event.content, event.baseVersion, reach);
      deps.saved(path, before, event.content);
      deps.changed(path, written.version);
      return written;
    }
    case 'create':
      await ops.create(path, reach);
      deps.changed(path);
      return { path };
    case 'mkdir':
      await ops.makeDirectory(path, reach);
      deps.changed(path);
      return { path };
    case 'delete':
      await ops.remove(path, reach);
      deps.changed(path);
      return { path };
    case 'rename': {
      const to = requireCanonical(event.to, 'destination');
      await ops.move(path, to, reach);
      deps.changed(path);
      deps.changed(to);
      return { path: to };
    }
  }
}

export async function handleHostFilesRequest(
  event: PatchHostFilesRequestEvent,
  sender: (e: WireEvent) => void,
  logger: Logger,
  hostId: string,
  deps: HostFilesDeps,
): Promise<void> {
  const base = { type: 'patch.host_files.response' as const, requestId: event.requestId, hostId };
  try {
    sender({ ...base, ok: true, ...(await run(event, deps)) });
  } catch (err) {
    const e =
      err instanceof HostFileError ? err : new HostFileError('internal', (err as Error).message);
    if (e.code === 'internal') {
      logger.warn({ op: event.op, path: event.path, err: e.message }, 'host files request failed');
    }
    sender({ ...base, ok: false, error: { code: e.code, message: e.message } });
  }
}
