// The JS half of PatchDeviceCheck (plugins/native/PatchDeviceCheckModule.kt): the device check key
// that signs with the fingerprint or screen lock (spec/10 § Device check). It only calls the module;
// the key and the prompt are native.

import { NativeModules, Platform } from 'react-native';

export type KeyState = 'none' | 'ready' | 'invalidated' | 'no_lock' | 'unsupported';

export interface KeyStatus {
  state: KeyState;
  detail?: string;
}

export interface Signed {
  /** ECDSA over SHA-256 in DER, base64url. */
  signature: string;
  /** 65 bytes `04‖X‖Y`, base64url. */
  publicKey: string;
}

/** The native module's own code: `check_cancelled`, `check_locked`, `check_no_lock`, `check_invalidated`, ... */
export class CheckError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CheckError';
  }
}

interface PatchDeviceCheckModule {
  status: (device: string) => Promise<KeyStatus>;
  makeKey: (device: string) => Promise<string>;
  sign: (device: string, message: string, reason: string) => Promise<Signed>;
}

function nativeModule(): PatchDeviceCheckModule | undefined {
  if (Platform.OS !== 'android') return undefined;
  return (NativeModules as Record<string, PatchDeviceCheckModule | undefined>)['PatchDeviceCheck'];
}

/** Whether this APK has the module. One that does not is told to update. */
export const hasDeviceCheck = (): boolean => nativeModule() !== undefined;

function needsUpdate(): CheckError {
  return new CheckError('check_needs_update', 'This version of Patch cannot check yet');
}

async function call<T>(run: (mod: PatchDeviceCheckModule) => Promise<T>): Promise<T> {
  const mod = nativeModule();
  if (!mod) throw needsUpdate();
  try {
    return await run(mod);
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && code.startsWith('check_')) {
      throw new CheckError(code, (e as Error).message);
    }
    throw e;
  }
}

export const keyStatus = (device: string): Promise<KeyStatus> => call((mod) => mod.status(device));

/** Makes the key and returns its public half. Refused unless there is none. */
export const makeKey = (device: string): Promise<string> => call((mod) => mod.makeKey(device));

/** Asks for the fingerprint or screen lock and signs `message`, which must be a server's device check message. */
export const signCheck = (device: string, message: string, reason: string): Promise<Signed> =>
  call((mod) => mod.sign(device, message, reason));
