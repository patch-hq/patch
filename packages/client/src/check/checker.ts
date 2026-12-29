import type { CheckChallenge, CheckKind, CheckProof } from '@patch/wire';

/** `no-lock`: no screen lock is set. `no-policy`: the Linux app's polkit policy is not installed. */
export type CheckerStatus =
  | 'ready'
  | 'locked'
  | 'unsupported'
  | 'no-lock'
  | 'no-policy'
  | 'invalidated';

/** What a platform supplies: its own way of asking the person to prove it is them. */
export interface DeviceChecker {
  kind: CheckKind;
  /** Never prompts. */
  status(): Promise<CheckerStatus>;
  /** Shows the system's check. `setUp` adds this device's key (or registration) to the proof. */
  prove(challenge: CheckChallenge, what: string, setUp: boolean): Promise<CheckProof | 'cancelled'>;
}

let current: { checker: DeviceChecker; label: () => string } | null = null;

/** `null` for a device whose app cannot check. `label` names this device to the others when it asks to be allowed. */
export function setDeviceChecker(checker: DeviceChecker | null, label = (): string => ''): void {
  current = checker && { checker, label };
}

export const deviceChecker = (): DeviceChecker | null => current?.checker ?? null;
export const deviceLabel = (): string => current?.label() ?? '';
