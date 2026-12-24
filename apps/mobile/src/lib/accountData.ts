// Whose data is on this phone. A refused or expired session loses the credential and nothing else:
// what the person made is still theirs and is there when they sign in again. The account is left
// only by signing out, or by pairing as a different account from the one the data belongs to; then
// everything of the first goes, before the second can read or send anything.

import * as FileSystem from 'expo-file-system/legacy';
import { clearDeviceCopies, forgetAccount, outbox } from '@patch/client';
import { laneOf } from '@patch/outbox';
import {
  OWNER_KEY,
  claimsOf,
  loadCredential,
  saveCredential,
  store,
  sweepAccountKeys,
} from './credential';
import { discardPendingTranscripts } from './transcriptCache';

/**
 * The cache directory holds what the account fetched, picked, annotated and had read aloud, and the
 * system may empty it at any time, so nothing there is kept but the update the phone downloaded for itself.
 */
async function sweepCacheFiles(): Promise<void> {
  const dir = FileSystem.cacheDirectory;
  if (!dir) return;
  for (const name of await FileSystem.readDirectoryAsync(dir)) {
    if (!/\.apk(\.part)?$/.test(name))
      await FileSystem.deleteAsync(dir + name, { idempotent: true });
  }
}

/** The account is left: its unsent work, drafts, copies, caches and files are dropped, in memory and on the phone. Resolves when the files are gone. */
export function leaveAccount(): Promise<void> {
  for (const entry of outbox.list()) outbox.discard(laneOf(entry), entry.localId);
  discardPendingTranscripts();
  clearDeviceCopies();
  forgetAccount();
  sweepAccountKeys();
  return sweepCacheFiles();
}

/** Pair with `jwt`. Unless it is the account whose data is here, that account is left first. */
export async function pairCredential(jwt: string): Promise<void> {
  const account = claimsOf(jwt)?.accountId;
  if (account === undefined || store().getString(OWNER_KEY) !== account) await leaveAccount();
  if (account === undefined) store().remove(OWNER_KEY);
  else store().set(OWNER_KEY, account);
  saveCredential(jwt);
}

/** A phone paired before the owner was recorded: the credential it holds names the owner of what is on it. */
export function recordOwner(): void {
  const jwt = loadCredential();
  const account = jwt === null ? undefined : claimsOf(jwt)?.accountId;
  if (account !== undefined && store().getString(OWNER_KEY) === undefined) {
    store().set(OWNER_KEY, account);
  }
}

/** What the person has not yet sent: messages and changes still in the outbox. */
export function unsentWork(): number {
  const { waiting, notSent } = outbox.stats(false);
  return waiting + notSent;
}

/** `message` for a sign-out question, with what the sign-out would throw away when there is something. */
export function signOutWarning(message: string): string {
  const n = unsentWork();
  if (n === 0) return message;
  return `${message} ${n} unsent ${n === 1 ? 'message or change' : 'messages or changes'} will be lost.`;
}
