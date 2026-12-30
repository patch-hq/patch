// What a failed file read, save or creation says to the user, in place of the host's code.

import { ApiError } from '../rest/request.js';

const SENTENCES: Readonly<Record<string, string>> = {
  not_found: 'This file is no longer there',
  not_a_file: 'This is a folder, not a file',
  binary: 'Not a text file',
  too_large: 'Too big to open (over 8 MB)',
  permission_denied: 'No permission for this file',
  conflict: 'Changed on disk',
  unknown_host: 'Host not found',
  host_offline: 'Host offline',
};

/** The sentence for a known code; anything else says what it said. */
export function fileErrorText(err: unknown): string {
  if (err instanceof ApiError) return SENTENCES[err.code] ?? err.message;
  return err instanceof Error ? err.message : String(err);
}

const NOT_MADE: Readonly<Record<string, (name: string) => string>> = {
  exists: (name) => `${name} already exists`,
  not_found: () => 'This folder is no longer there',
  permission_denied: () => 'No permission for this folder',
};

/** Why a file called `name` could not be made. */
export function newFileErrorText(err: unknown, name: string): string {
  const sentence = err instanceof ApiError ? NOT_MADE[err.code] : undefined;
  return sentence ? sentence(name) : fileErrorText(err);
}
