import type { ChatEventEntry } from './types.js';

type Settled = Pick<ChatEventEntry, 'permissionCancelled' | 'permissionEnded'>;

/** The word for a request that was not approved. */
export const notApprovedWord = ({ permissionEnded }: Settled): string =>
  permissionEnded === 'expired'
    ? 'Expired'
    : permissionEnded === 'withdrawn'
      ? 'Withdrawn'
      : 'Denied';

/** Why an approval given on this device ran nothing. */
export const approvedTooLate = ({ permissionEnded }: Settled): string =>
  permissionEnded === 'expired'
    ? 'Not run: it expired before your approval arrived'
    : 'Not run: the turn was stopped before your approval arrived';
