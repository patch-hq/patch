// Opening a real path so that what is open is what the path was judged to be. Checking the path again by name
// after the open proves nothing: a link can be put there for the open and taken away before the check.

import { constants, readlinkSync } from 'node:fs';

/** macOS fails an open with any link on the way. Linux says afterwards where the open file is (`isOpenAt`). */
const NO_LINKS = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW;

/** For reading a real path. Not blocking: a pipe put there would hold the host until something wrote to it. */
export const OPEN_NO_LINKS = constants.O_RDONLY | constants.O_NONBLOCK | NO_LINKS;

/** For writing one, made if it is not there. What it holds is kept until it is known to be the right file. */
export const WRITE_NO_LINKS =
  constants.O_WRONLY | constants.O_CREAT | constants.O_NONBLOCK | NO_LINKS;

/** Whether an open with `OPEN_NO_LINKS` failed for a link on the way. */
export const metLink = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ELOOP';

/** Linux's name for an open file or folder, which leads to it wherever it has been moved. */
export const nameOfOpen = (fd: number): string => `/proc/${process.pid}/fd/${fd}`;

/** Whether `fd`, opened at `realPath` with `OPEN_NO_LINKS`, was reached through no link. */
export const isOpenAt = (fd: number, realPath: string): boolean =>
  process.platform === 'darwin' || readlinkSync(nameOfOpen(fd)) === realPath;
