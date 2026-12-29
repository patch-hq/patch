// Changing or removing one of Claude Code's MCP servers in its own config
// (spec/02 § Claude Code's MCP servers). Claude Code rewrites these files too,
// so a write takes the lock Claude Code takes around its own (`<file>.lock`),
// reads the file as it is now, changes that one server and nothing else, and
// puts the file back whole.

import { realpathSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import type { ClaudeMcpOrigin, ClaudeMcpTarget } from '@patch/wire';
import { writeFileAtomicSync } from '../atomicWrite.js';
import { isRecord, type ClaudePaths } from './read.js';

/** A change Claude Code's config refused, with why. */
export class ClaudeMcpWriteError extends Error {}

function fileOf(paths: ClaudePaths, origin: ClaudeMcpOrigin): string {
  if (origin.file === 'settings') return paths.settings;
  if (origin.file === 'mcpjson') return join(origin.folder ?? '', '.mcp.json');
  return paths.global;
}

/** The file a change at `origin` is written to, every symlink resolved. */
export function claudeMcpFile(paths: ClaudePaths, origin: ClaudeMcpOrigin): string {
  try {
    return realpathSync(fileOf(paths, origin));
  } catch {
    throw new ClaudeMcpWriteError(`${fileOf(paths, origin)} does not exist`);
  }
}

/** The `mcpServers` object the origin names, inside the parsed file. */
function serversOf(root: Record<string, unknown>, origin: ClaudeMcpOrigin): unknown {
  if (origin.file !== 'project') return root['mcpServers'];
  const projects = root['projects'];
  const project =
    isRecord(projects) && origin.folder !== undefined ? projects[origin.folder] : undefined;
  return isRecord(project) ? project['mcpServers'] : undefined;
}

/** The entry with its new way of being reached; every other key it has stays. */
function retarget(
  existing: Record<string, unknown>,
  target: ClaudeMcpTarget,
): Record<string, unknown> {
  const { command: _c, args: _a, env: _e, url: _u, type, ...rest } = existing;
  if ('url' in target) return { ...rest, type: type === 'sse' ? 'sse' : 'http', url: target.url };
  return {
    ...rest,
    ...(type === 'stdio' ? { type } : {}),
    command: target.command,
    args: target.args,
    env: target.env,
  };
}

/**
 * Replace the server `name` at `origin` with `target`, or remove it when
 * `target` is null. Refuses a server that is not there (adding one is not done
 * from Patch) and a file that is not JSON.
 */
export async function writeClaudeMcp(
  paths: ClaudePaths,
  origin: ClaudeMcpOrigin,
  name: string,
  target: ClaudeMcpTarget | null,
): Promise<void> {
  const file = claudeMcpFile(paths, origin);
  const release = await lockfile.lock(file, {
    lockfilePath: `${file}.lock`,
    retries: { retries: 8, minTimeout: 50, maxTimeout: 500 },
  });
  try {
    const text = readFileSync(file, 'utf8');
    let root: unknown;
    try {
      root = JSON.parse(text);
    } catch {
      throw new ClaudeMcpWriteError(`${file} is not valid JSON, so it was left as it is`);
    }
    const servers = isRecord(root) ? serversOf(root, origin) : undefined;
    const existing = isRecord(servers) ? servers[name] : undefined;
    if (!isRecord(servers) || !isRecord(existing)) {
      throw new ClaudeMcpWriteError(
        `${name} is not in ${file}; adding a server is not done from Patch`,
      );
    }
    if (target === null) delete servers[name];
    else servers[name] = retarget(existing, target);

    const indent = /^( +|\t)"/m.exec(text)?.[1] ?? 2;
    const out = `${JSON.stringify(root, null, indent)}${text.endsWith('\n') ? '\n' : ''}`;
    writeFileAtomicSync(file, out, statSync(file).mode & 0o777);
  } finally {
    await release();
  }
}
