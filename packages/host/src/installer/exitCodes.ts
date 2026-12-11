// What the installer's exit status says. The host that started an update reads it to
// record why the update failed, so these are a contract with `update/apply.ts`, and an
// update's installer exits non-zero only while `current` still names the old version.

export const EXIT = {
  ok: 0,
  /** Not an installer failure: the person declined, or an unexpected error. */
  failed: 1,
  usage: 64,
  /** The artifact is for a different platform, or carries no skill, CLI or host program. */
  target: 65,
  /** The staged build did not pass its own load check, or holds dangling links. */
  selfcheck: 66,
  service: 69,
  /** The service was restarted and is not staying up. */
  notRunning: 70,
  /** The disk is full. */
  disk: 74,
  pairing: 75,
  revoked: 77,
  config: 78,
} as const;

/** A failure with the exit status that says what kind it was. */
export class InstallerError extends Error {
  constructor(
    readonly exit: number,
    message: string,
  ) {
    super(message);
    this.name = 'InstallerError';
  }
}
