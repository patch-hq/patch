import type { CheckError } from '@patch/wire';

/** What a person is told when the check does not let an approval through. */
export const CHECK_WORDS: Record<CheckError, string> = {
  check_required: 'Update Patch on this device, or approve on another one.',
  check_failed: 'Not approved: the check did not hold.',
  check_unknown_device: 'This device cannot approve yet. Allow it from a device that can.',
  check_unreadable: 'The check cannot be read on the server. Reset it there.',
};
