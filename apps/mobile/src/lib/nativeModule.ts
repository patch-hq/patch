import { NativeModules, Platform } from 'react-native';

/** The registered Android native module `name`. A missing one is a stale prebuild, so it throws. */
export function requireNative<T>(name: string): T {
  if (Platform.OS !== 'android') throw new Error(`${name} is Android only`);
  const mod = (NativeModules as Record<string, unknown>)[name];
  if (!mod) {
    throw new Error(
      `${name} native module missing — is its package registered and the prebuild current?`,
    );
  }
  return mod as T;
}
