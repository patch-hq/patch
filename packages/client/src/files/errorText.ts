// What a failed file read or save says to the user, in place of the host's code.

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
