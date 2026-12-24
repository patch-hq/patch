// Whose data a device holds, for every surface. A refused or expired session loses the credential and
// nothing else; the account is left only by signing out, or by signing in as a different account from the
// one whose data is here. Each surface says which of its stored keys describe the device itself and
// keeps those; everything else on it belongs to the account and goes.

import { laneOf } from '@patch/outbox';
import { clearDeviceCopies } from '../copy/deviceCopy.js';
import { clearMediaLinks } from '../lib/mediaLinks.js';
import { outbox } from '../delivery/outbox.js';
import { platform } from '../platform.js';
import { forgetAccount } from '../stores/accountStore.js';

/** The stored id of the account whose data this device holds. Describes the device's data, so it outlives a sign-out. */
export const OWNER_KEY = 'patch.dataOwner.v1';

/** True when the data here does not belong to `accountId`, or no one can say whose it is. */
export function isOtherAccount(accountId: string | undefined): boolean {
  return accountId === undefined || platform().storage.getString(OWNER_KEY) !== accountId;
}

export function setOwner(accountId: string | undefined): void {
  if (accountId === undefined) platform().storage.remove(OWNER_KEY);
  else platform().storage.set(OWNER_KEY, accountId);
}

/** A device signed in before the owner was kept: the credential it holds names the owner of what is on it. */
export function recordOwner(accountId: string | undefined): void {
  if (accountId !== undefined && platform().storage.getString(OWNER_KEY) === undefined) {
    setOwner(accountId);
  }
}

/** The account is left: its unsent work, copies, stores and stored keys go, except the keys named as the device's. */
export function leaveAccount(deviceKeys: readonly string[]): void {
  for (const entry of outbox.list()) outbox.discard(laneOf(entry), entry.localId);
  clearDeviceCopies();
  clearMediaLinks();
  forgetAccount();
  const storage = platform().storage;
  for (const key of storage.keys('')) if (!deviceKeys.includes(key)) storage.remove(key);
}

/** What the person has not yet sent: messages and changes still in the outbox. */
export function unsentWork(): number {
  const { waiting, notSent } = outbox.stats(false);
  return waiting + notSent;
}

/**
 * `message` for a sign-out question, with what the sign-out would throw away when there is something: unsent
 * messages and changes, and `recordings` kept on the device that are not yet words (the surface counts those).
 */
export function signOutWarning(message: string, recordings = 0, meetingSeconds = 0): string {
  const n = unsentWork();
  const lost: string[] = [];
  if (n > 0) lost.push(`${n} unsent ${n === 1 ? 'message or change' : 'messages or changes'}`);
  if (recordings > 0)
    lost.push(
      `${recordings} ${recordings === 1 ? 'recording' : 'recordings'} not yet turned into words`,
    );
  if (meetingSeconds > 0)
    lost.push(`${Math.max(1, Math.round(meetingSeconds / 60))} min of meeting audio not yet sent`);
  return lost.length === 0 ? message : `${message} ${lost.join(' and ')} will be lost.`;
}
