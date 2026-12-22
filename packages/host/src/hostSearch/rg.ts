// The ripgrep every host search runs on: the prebuilt binary that ships with
// the host (`@vscode/ripgrep`), never one found on PATH.

import { execFile } from 'node:child_process';
import { rgPath } from '@vscode/ripgrep';

/** Hidden files are searched like any others; `.git` never is. */
export const RG_COMMON_ARGS = ['--hidden', '--glob', '!.git', '--no-messages'] as const;

export { rgPath };

/** Runs the bundled `rg` once. Host startup calls this, so a host that cannot search does not start. */
export function verifyRipgrep(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(rgPath, ['--version'], (err, stdout) => {
      if (err) {
        reject(
          new Error(
            `ripgrep (${rgPath}) cannot run: ${err.message}. Search needs it; reinstall the host.`,
          ),
        );
        return;
      }
      resolve(stdout.split('\n')[0] ?? '');
    });
  });
}
