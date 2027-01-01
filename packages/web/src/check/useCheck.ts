import { deviceChecker, stopWords, type CheckRefused, type CheckStop } from '@patch/client';

export const wordsFor = (stop: CheckStop | CheckRefused): string =>
  stopWords(stop, deviceChecker()?.kind);

/** What this device is called in "Confirm this … on another device". */
export function deviceNoun(): string {
  const kind = deviceChecker()?.kind;
  return kind === 'p256'
    ? 'Mac'
    : kind === 'ed25519'
      ? 'computer'
      : kind === 'webauthn'
        ? 'browser'
        : 'device';
}
