// Whose data is on this phone (spec/12 § Whose data it is): the shared rule in `@patch/client`, with what is the
// phone's own to drop besides stored keys: transcripts waiting to be written, and the files the account left in the cache.

import * as FileSystem from 'expo-file-system/legacy';
import {
  isOtherAccount,
  leaveAccount as leave,
  recordOwner as record,
  setOwner,
} from '@patch/client';
import { DEVICE_KEYS, claimsOf, loadCredential, saveCredential } from './credential';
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

/** The account is left: everything of it on this phone is dropped. Resolves when the files are gone. */
export function leaveAccount(): Promise<void> {
  leave(DEVICE_KEYS);
  discardPendingTranscripts();
  return sweepCacheFiles();
}

/** Pair with `jwt`. Unless it is the account whose data is here, that account is left first. */
export async function pairCredential(jwt: string): Promise<void> {
  const account = claimsOf(jwt)?.accountId;
  if (isOtherAccount(account)) await leaveAccount();
  setOwner(account);
  saveCredential(jwt);
}

/** A phone paired before the owner was recorded: the credential it holds names the owner of what is on it. */
export function recordOwner(): void {
  const jwt = loadCredential();
  record(jwt === null ? undefined : claimsOf(jwt)?.accountId);
}
