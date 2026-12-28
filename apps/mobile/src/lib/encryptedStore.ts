import { createMMKV, deleteMMKV, existsMMKV, type MMKV } from 'react-native-mmkv';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

const PLAIN_ID = 'patch.mobile';
const ENCRYPTED_ID = 'patch.mobile.encrypted';
/** Kept only once the encrypted store is complete, so a phone with a key has no use for the plain one. */
const KEY_NAME = 'patch.storeKey.v1';
/** A push opens the store while the phone is locked. */
const KEY_OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

/** The phone's store, under a key held by Android Keystore or the iOS Keychain (spec/10 § Renewal). */
export function openEncryptedStore(): MMKV {
  const kept = SecureStore.getItem(KEY_NAME, KEY_OPTIONS);
  if (kept) {
    // Not in the run that copied it: MMKV frees a deleted store that run still holds.
    deleteMMKV(PLAIN_ID);
    return createMMKV({ id: ENCRYPTED_ID, encryptionKey: kept, encryptionType: 'AES-256' });
  }
  if (existsMMKV(ENCRYPTED_ID)) {
    if (!existsMMKV(PLAIN_ID)) {
      throw new Error(
        "The key to Patch's storage is gone. Clear the app's storage and pair again.",
      );
    }
    deleteMMKV(ENCRYPTED_ID);
  }
  // MMKV takes at most 32 characters of key: 16 random bytes in hex.
  const key = Array.from(Crypto.getRandomBytes(16), (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
  // Created empty on a new phone, so a first run cut short is not read as a lost key.
  const plain = createMMKV({ id: PLAIN_ID });
  // Copied, then encrypted: MMKV 2.4.1 importing into an encrypted store keeps pointers into the
  // source's file, and aborts the app when it frees one.
  const store = createMMKV({ id: ENCRYPTED_ID });
  store.importAllFrom(plain);
  store.encrypt(key, 'AES-256');
  if (!plain.getAllKeys().every((k) => store.contains(k))) {
    throw new Error("Patch's storage could not be encrypted.");
  }
  SecureStore.setItem(KEY_NAME, key, KEY_OPTIONS);
  return store;
}
