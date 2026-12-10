import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PostTask } from './types.js';

/**
 * The patch-cli skill, in the user's own skills directory (spec/17 § Skill): written on install
 * and rewritten on every update, so every chat on this host can drive the CLI and the skill
 * matches the host it describes.
 */
export const skillTask: PostTask = {
  id: 'skill',
  async run({ installDir, home, io }) {
    const src = join(installDir, 'skill', 'patch-cli');
    if (!existsSync(join(src, 'SKILL.md'))) {
      throw new Error(`the artifact carries no patch-cli skill at ${src}`);
    }
    const dest = join(home, '.claude', 'skills', 'patch-cli');
    mkdirSync(dirname(dest), { recursive: true });
    rmSync(dest, { force: true, recursive: true });
    cpSync(src, dest, { recursive: true });
    io.out(`  patch-cli skill written to ${dest}`);
  },
};
