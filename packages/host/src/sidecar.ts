import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { bundledSidecarDir } from './installPaths.js';

/** Run a command to completion, capturing output; never throws on a non-zero exit. */
export function runProcess(
  command: string,
  args: string[],
  opts: { cwd?: string; env?: Record<string, string | undefined> },
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      ...(opts.env !== undefined ? { env: opts.env } : {}),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolvePromise({ code: code ?? -1, stdout, stderr }));
  });
}

/** Where `uv` might already be on this host. */
export function uvCandidates(patchHome: string): string[] {
  return [
    join(patchHome, 'tools', 'uv'),
    join(homedir(), '.local', 'bin', 'uv'),
    '/usr/local/bin/uv',
    '/opt/homebrew/bin/uv',
    '/usr/bin/uv',
  ];
}

/** How the host spawns a voice component's sidecar (cwd, venv, own source on PYTHONPATH, `uv`). */
export function sidecarSpawn(
  componentId: 'whisper' | 'kokoro',
  patchHome: string,
  components: { runtimeDir(id: string): string },
): {
  cwd: string;
  env: { UV_PROJECT_ENVIRONMENT: string; PYTHONPATH: string };
  uvPath: string;
} {
  const cwd =
    process.env[`${componentId.toUpperCase()}_SIDECAR_CWD`] ?? bundledSidecarDir(componentId);
  return {
    cwd,
    env: {
      UV_PROJECT_ENVIRONMENT: components.runtimeDir(componentId),
      PYTHONPATH: join(cwd, 'src'),
    },
    uvPath: uvCandidates(patchHome).find((p) => existsSync(p)) ?? 'uv',
  };
}
