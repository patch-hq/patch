// Whose data is on this phone (spec/12 § Whose data it is): the shared rule in `@patch/client`, with what is the
// phone's own to drop besides stored keys: transcripts waiting to be written, and the files the account left in the cache.

import * as ed from '@noble/ed25519';
import * as FileSystem from 'expo-file-system/legacy';
import {
  isOtherAccount,
  leaveAccount as leave,
  recordOwner as record,
  setOwner,
  signOutWarning,
} from '@patch/client';
import { DEVICE_KEYS, claimsOf, loadCredential, saveCredential } from './credential';
import { setRoute, type ServerRoute } from '../config';
import { base64UrlToBytes, getOrCreateDeviceKeypair } from './deviceKey';
import { discardPendingTranscripts } from './transcriptCache';
import { useUiStore } from '../stores/uiStore';
import { errorCopy } from '@patch/wire';
import { recordingStore } from './recordingStore';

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
export async function leaveAccount(): Promise<void> {
  leave(DEVICE_KEYS);
  discardPendingTranscripts();
  // Recordings of the account go with it (a refused session never gets here, so it keeps them).
  await Promise.all([sweepCacheFiles(), recordingStore.clear()]);
}

/** The sign-out question: what leaving would lose, recordings not yet words included. */
export async function signOutQuestion(message: string): Promise<string> {
  try {
    const kept = (await recordingStore.all()).filter((m) => !m.landed).length;
    return signOutWarning(message, kept);
  } catch (e) {
    // Said, and the question still asks: an unreadable store is no reason the person cannot sign out.
    useUiStore.getState().pushError(errorCopy.title('recordingFailed'), { detail: e as Error });
    return `${message} The recordings on this device could not be counted.`;
  }
}

/**
 * The account `jwt` names, once its signature is that account's own: the id is its public key. It
 * must be made for this phone's key, or any credential the account ever signed would do.
 */
function accountThatSigned(jwt: string): string {
  const [header, payload, signature = ''] = jwt.split('.');
  const claims = claimsOf(jwt);
  if (claims && claims.devicePublicKey !== getOrCreateDeviceKeypair().publicKey) {
    throw new Error('This server’s credential was not made for this phone');
  }
  const account = claims?.accountId;
  try {
    const body = new TextEncoder().encode(`${header}.${payload}`);
    if (account && ed.verify(base64UrlToBytes(signature), body, base64UrlToBytes(account))) {
      return account;
    }
  } catch {
    // Not a key or a signature at all.
  }
  throw new Error('This server’s credential is not signed by the account it names');
}

/**
 * Pair with `jwt`, which the server at `route` gave. Unless it is the account whose data is here,
 * that account is left first: any server can write that account's name, so the signature is what
 * says it is.
 */
export async function pairCredential(jwt: string, route: ServerRoute): Promise<void> {
  const account = accountThatSigned(jwt);
  if (isOtherAccount(account)) await leaveAccount();
  setOwner(account);
  setRoute(route);
  saveCredential(jwt);
}

/** A phone paired before the owner was recorded: the credential it holds names the owner of what is on it. */
export function recordOwner(): void {
  const jwt = loadCredential();
  record(jwt === null ? undefined : claimsOf(jwt)?.accountId);
}
