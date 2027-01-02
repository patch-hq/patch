import type { CheckError } from '@patch/wire';

/** What a person is told when the check does not let an approval through. */
export const CHECK_WORDS: Record<CheckError, string> = {
  check_required: 'Update Patch on this device to approve here.',
  check_failed: 'Not approved: the check did not hold.',
  check_unreadable: 'The check cannot be read on the server.',
};
