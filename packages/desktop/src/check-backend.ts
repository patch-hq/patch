// What a platform's device check offers the page, as the preload bridge shows it (`patch.check`).

export type CheckStatus = 'ready' | 'locked' | 'unsupported' | 'no-policy';

export type CheckResult = { signature: string; publicKey: string } | 'cancelled';

export interface CheckBackend {
  kind: 'p256' | 'ed25519';
  /** Never asks the person anything. */
  status(): Promise<CheckStatus>;
  /** Shows the system's window. Throws, in words, on a real error. */
  sign(message: string, what: string): Promise<CheckResult>;
}
