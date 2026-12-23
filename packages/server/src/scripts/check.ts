// `patch-server check`: whether this release can run on this machine and its data. Prints why not
// and exits 1; the installer stops there with nothing changed.

import { releaseProblem, serverEnv } from '../release-check.js';

let problem: string | null;
try {
  const home = process.env['PATCH_SERVER_HOME'];
  if (!home) throw new Error('PATCH_SERVER_HOME is not set');
  // Before the server's modules load: some read the environment as they do.
  Object.assign(process.env, serverEnv(home, process.env));
  problem = await releaseProblem();
} catch (err) {
  problem = err instanceof Error ? err.message : String(err);
}
if (problem) {
  process.stderr.write(`patch-server check: ${problem}\n`);
  process.exit(1);
}
process.stdout.write('patch-server check: this release can run here\n');
