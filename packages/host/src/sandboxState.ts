// Whether the agent sandbox works on this host, asked of the host itself rather than
// inferred from how the last install went. macOS has `sandbox-exec` built in. Linux
// needs bubblewrap and socat, and a kernel that lets bwrap create a user namespace
// (`command -v bwrap` does not answer that: on an AppArmor-restricted host the binary is
// present and every run fails, so one is run).

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { SandboxState } from '@patch/wire';

const run = promisify(execFile);

/** The one step that provisions it, and prints the exact commands when it needs root. */
export const SANDBOX_REMEDY = 'Run ~/.patch/current/install --post-only';

const has = (program: string): Promise<boolean> =>
  run('sh', ['-c', `command -v ${program}`]).then(
    () => true,
    () => false,
  );

export async function checkSandbox(platform: NodeJS.Platform): Promise<SandboxState> {
  if (platform === 'darwin') return { state: 'ready' };
  if (platform !== 'linux') {
    return { state: 'unavailable', reason: `no agent sandbox is available on ${platform}` };
  }
  const missing: string[] = [];
  for (const program of ['bwrap', 'socat']) if (!(await has(program))) missing.push(program);
  if (missing.length > 0) {
    return {
      state: 'unavailable',
      reason: `${missing.join(' and ')} not installed`,
      remedy: SANDBOX_REMEDY,
    };
  }
  try {
    await run('bwrap', ['--ro-bind', '/', '/', '--unshare-user', 'true']);
    return { state: 'ready' };
  } catch (err) {
    const e = err as { stderr?: string; message: string };
    return {
      state: 'unavailable',
      reason: `bwrap cannot create a user namespace: ${(e.stderr ?? e.message).trim()}`,
      remedy: SANDBOX_REMEDY,
    };
  }
}
