// A test that starts turn runners ends them: closing a session returns when claude has exited, while the
// runner is still winding down, and a runner whose folder is removed under it never finishes.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isAlive } from '../../src/turnDir.js';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The runner process of each turn folder under `turnsDir` that has one. */
function runnerPids(turnsDir: string): number[] {
  if (!existsSync(turnsDir)) return [];
  return readdirSync(turnsDir).flatMap((name) => {
    try {
      const info = JSON.parse(readFileSync(join(turnsDir, name, 'runner.json'), 'utf8')) as {
        pid: number;
      };
      return [info.pid];
    } catch {
      return [];
    }
  });
}

/** Wait for the runners under `turnsDir` to exit; any that will not is killed, and the test says so. */
export async function endRunners(turnsDir: string): Promise<void> {
  const pids = runnerPids(turnsDir);
  for (let i = 0; i < 200 && pids.some(isAlive); i++) await sleep(25);
  const stuck = pids.filter(isAlive);
  for (const pid of stuck) process.kill(pid, 'SIGKILL');
  if (stuck.length > 0)
    throw new Error(`runners did not exit after their sessions closed: ${stuck}`);
}
