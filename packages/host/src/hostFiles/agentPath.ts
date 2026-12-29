// The file an agent's request really reaches (spec/02 § Files): what a person is shown, and all the request may touch.

import { constants, existsSync } from 'node:fs';
import { type FileHandle, open, readlink, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { HostFileOp, PatchHostFilesRequestEvent } from '@patch/wire';
import { expandHome } from '../expandHome.js';
import { reachesHostKeys } from '../keyGuard.js';
import { prompts } from '../promptStore.js';
import { fsError, HostFileError, requireCanonical } from './errors.js';
import type { Reach } from './ops.js';

interface Deps {
  home?: string;
  patchHome: string;
}
type Asked = Pick<PatchHostFilesRequestEvent, 'op' | 'path' | 'to'>;

/** These act on a name, so a link there is itself what is made, moved or deleted. Every other op reaches what it points at. */
const ON_THE_NAME: ReadonlySet<HostFileOp> = new Set(['create', 'mkdir', 'rename', 'delete']);

/** `path` through every link, as far as it exists. */
async function real(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    const parent = dirname(path);
    if ((code !== 'ENOENT' && code !== 'ENOTDIR') || parent === path) throw fsError(err, path);
    return join(await real(parent), basename(path));
  }
}

function refuseKeys(path: string, op: HostFileOp, { patchHome }: Deps): void {
  // A folder moved takes the key files under it along, as a search of it reads them.
  const as = op === 'rename' ? 'Grep' : 'file';
  if (reachesHostKeys(as, { path }, { patchHome, cwd: '/' })) {
    throw new HostFileError('permission_denied', prompts.text('denial.host-keys'));
  }
}

/** What an agent's request comes to on this disk, or a refusal when that is one of the host's key files. */
export async function resolveForAgent(
  { op, path, to }: Asked,
  deps: Deps,
): Promise<{ path: string; to?: string }> {
  const reach = async (named: string | undefined, what?: string): Promise<string> => {
    const written = named === undefined ? undefined : expandHome(named);
    const absolute =
      written !== undefined && isAbsolute(written)
        ? resolve(written)
        : requireCanonical(written, what);
    const at =
      ON_THE_NAME.has(op) && absolute !== '/'
        ? join(await real(dirname(absolute)), basename(absolute))
        : await real(absolute);
    refuseKeys(at, op, deps);
    return at;
  };
  return {
    path: await reach(path ?? (op === 'list' ? (deps.home ?? homedir()) : undefined)),
    ...(op === 'rename' ? { to: await reach(to, 'destination') } : {}),
  };
}

const moved = (path: string): HostFileError =>
  new HostFileError('conflict', prompts.render('denial.sensitive-file-moved', { path }));

/** Refuses a request whose paths are not where they really lead, as when a link took a file's place after a person allowed it. */
export async function atRealPath(asked: Asked, deps: Deps): Promise<void> {
  const now = await resolveForAgent(asked, deps);
  if (now.path !== asked.path) throw moved(asked.path ?? now.path);
  if (now.to !== asked.to) throw moved(asked.to ?? now.to!);
}

/** macOS fails an open with any link on the way. Linux says afterwards where the open file is. */
const NO_LINKS = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW;
const openAs = (fd: number): string => `/proc/${process.pid}/fd/${fd}`;

/** Opens `at`, which `atRealPath` has judged, or refuses when a link has been put on the way there since. */
async function openHeld(at: string, path: string): Promise<FileHandle> {
  let file: FileHandle;
  try {
    // Not blocking: a pipe put there would hold the request until something wrote to it.
    file = await open(at, constants.O_RDONLY | constants.O_NONBLOCK | NO_LINKS);
  } catch (err) {
    throw (err as NodeJS.ErrnoException).code === 'ELOOP' ? moved(path) : fsError(err, path);
  }
  if (process.platform === 'darwin' || (await readlink(openAs(file.fd))) === at) return file;
  await file.close();
  throw moved(path);
}

/** Only what `atRealPath` judged, whatever its name leads to by then: the file or folder is opened, and used as opened. */
export const asJudged: Reach = {
  real: async (path) => path,
  open: (path) => openHeld(path, path),
  async within(folder, path, use) {
    const held = await openHeld(folder, path);
    try {
      if (process.platform !== 'darwin') return await use(openAs(held.fd));
      const { dev, ino } = await held.stat({ bigint: true });
      const byId = `/.vol/${dev}/${ino}`;
      // A disk that is not Apple's own format has no names of this kind (spec/02 § Files says what that leaves).
      return await use(existsSync(byId) ? byId : folder);
    } finally {
      await held.close();
    }
  },
};
