import { createHash } from 'node:crypto';
import { isAbsolute, posix } from 'node:path';
import type { WireEvent } from '@patch/wire';

/** The biggest text file the service reads or writes; the content rides one JSON frame each way. */
export const HOST_FILE_MAX_BYTES = 8 * 1024 * 1024;

/** The biggest file `raw` sends; bytes grow by a third as base64 on the host link. */
export const HOST_RAW_MAX_BYTES = 25 * 1024 * 1024;

export type HostFileErrorCode = NonNullable<
  Extract<WireEvent, { type: 'patch.host_files.response' }>['error']
>['code'];

export class HostFileError extends Error {
  constructor(
    readonly code: HostFileErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** SHA-256 hex of some bytes — the `version` a write must echo back. */
export function contentVersion(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Absolute and already normal: `posix.normalize` would change nothing, and no
 * trailing slash except on `/` itself. Anything else is ambiguous about which
 * file it means, so it is refused instead of guessed at.
 */
export function isCanonicalAbsolute(path: string): boolean {
  if (!isAbsolute(path)) return false;
  if (posix.normalize(path) !== path) return false;
  return path === '/' || !path.endsWith('/');
}

export function requireCanonical(path: string | undefined, what = 'path'): string {
  if (path === undefined || !isCanonicalAbsolute(path)) {
    throw new HostFileError(
      'path_invalid',
      `${what} must be absolute and normalised: ${path ?? '(none)'}`,
    );
  }
  return path;
}

export const changedOnDisk = (path: string): HostFileError =>
  new HostFileError(
    'conflict',
    `${path} changed on disk since it was opened; reopen it to see the new version`,
  );

/** Is this buffer text the editor can show and save back byte-for-byte? */
export function isUtf8Text(bytes: Buffer): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

const FS_CODES: Record<string, [HostFileErrorCode, string]> = {
  ENOENT: ['not_found', 'nothing at'],
  ENOTDIR: ['not_found', 'nothing at'],
  EACCES: ['permission_denied', 'permission denied:'],
  EPERM: ['permission_denied', 'permission denied:'],
  EEXIST: ['exists', 'already exists:'],
  ENOTEMPTY: ['not_empty', 'directory is not empty:'],
};

/** Map a node:fs failure onto the response's typed codes. */
export function fsError(err: unknown, path: string): HostFileError {
  if (err instanceof HostFileError) return err;
  const mapped = FS_CODES[(err as NodeJS.ErrnoException).code ?? ''];
  if (mapped) return new HostFileError(mapped[0], `${mapped[1]} ${path}`);
  return new HostFileError('internal', `${path}: ${(err as Error).message}`);
}
