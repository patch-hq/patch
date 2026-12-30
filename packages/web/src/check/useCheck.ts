import { useEffect, useState } from 'react';
import {
  deviceChecker,
  stopWords,
  useCheckStore,
  type CheckRefused,
  type CheckStop,
  type CheckerStatus,
} from '@patch/client';

/** Why this device can never approve while the check is required, or null. A locked device is only a moment, so it is not one. */
export function useCannotApprove(): CheckStop | null {
  const required = useCheckStore((s) => s.server?.required === true);
  const checker = deviceChecker();
  const [status, setStatus] = useState<CheckerStatus | null>(null);
  useEffect(() => {
    if (required && checker) void checker.status().then(setStatus);
  }, [required, checker]);
  if (!required) return null;
  if (!checker) return 'update';
  if (status === 'unsupported') return 'cannot-check';
  if (status === 'no-lock' || status === 'no-policy') return status;
  return null;
}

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
