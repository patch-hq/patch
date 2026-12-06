import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Run a command to completion, capturing its output. Backs the on-demand
 * provisioning of a voice sidecar's Python runtime (§ ComponentManager below).
 * Never throws on a non-zero exit — the caller decides what a failure means and
 * reports it with what the command printed.
 */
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

/**
 * Where `uv` might already be on this host, before one is installed for it:
 * a previous provision's copy, the user's own install, the usual system paths.
 */
export function uvCandidates(patchHome: string): string[] {
  return [
    join(patchHome, 'tools', 'uv'),
    join(homedir(), '.local', 'bin', 'uv'),
    '/usr/local/bin/uv',
    '/opt/homebrew/bin/uv',
    '/usr/bin/uv',
  ];
}
