import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PostTask } from './types.js';

/**
 * The `patch` program the skill tells every chat on this host to run. The launcher runs the
 * artifact's own pinned Node against the bundled CLI, so it needs nothing on the host.
 */
export const cliTask: PostTask = {
  id: 'cli',
  async run({ installDir, stableNode, home, env, io }) {
    const bundle = join(installDir, 'bin', 'patch.js');
    if (!existsSync(bundle)) {
      throw new Error(
        `the artifact carries no patch CLI at ${bundle}, so the patch-cli skill describes commands this host cannot run`,
      );
    }
    if (stableNode.length === 0 || !existsSync(stableNode)) {
      throw new Error(
        `the host runtime is ${stableNode.length === 0 ? 'not known' : `missing at ${stableNode}`}, so a patch launcher written now would not run; the existing launcher is left as it is`,
      );
    }
    const binDir = join(home, '.local', 'bin');
    mkdirSync(binDir, { recursive: true });
    const launcher = join(binDir, 'patch');
    const tmp = `${launcher}.new-${process.pid}`;
    writeFileSync(
      tmp,
      `#!/bin/sh\nexec ${JSON.stringify(stableNode)} ${JSON.stringify(bundle)} "$@"\n`,
      { encoding: 'utf8', mode: 0o755 },
    );
    // Replace a legacy symlink itself, never follow it into the CLI bundle.
    renameSync(tmp, launcher);
    chmodSync(launcher, 0o755);
    io.out(`  patch CLI installed at ${launcher}`);
    if (!(env['PATH'] ?? '').split(':').includes(binDir)) {
      io.out(`  NOTE: ${binDir} is not on PATH — add it to run \`patch\``);
    }
  },
};
