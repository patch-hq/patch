// Which project a Claude project folder's memories belong to (spec/02 § Memories):
// the git origin of the folder it stands for, else that folder's own name.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { memoryProjectKey } from '@patch/wire';
import { resolveProjectDir } from './claudeSettings.js';

const run = promisify(execFile);

/** The `origin` remote of a folder, or null when it is not a repository or has none. */
export async function gitOrigin(folder: string): Promise<string | null> {
  try {
    const { stdout } = await run('git', ['-C', folder, 'config', '--get', 'remote.origin.url']);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/** The key for a folder. */
export async function keyOfFolder(folder: string): Promise<string> {
  return memoryProjectKey(await gitOrigin(folder), folder);
}

/** The key for a Claude project folder named as Claude Code encodes it; the encoded name itself when the folder is gone. */
export async function keyOfProjectDir(
  dirName: string,
  cache: Map<string, string[]> = new Map(),
): Promise<string> {
  const folder = resolveProjectDir(dirName, cache);
  return folder === undefined ? dirName : keyOfFolder(folder);
}
