/**
 * The agent's process ended and neither a result nor an error from the
 * provider came before it did. The message is empty on purpose: Patch has
 * nothing to say beyond the fact, which the surfaces state themselves.
 */
export class TurnStoppedError extends Error {
  override readonly name = 'TurnStoppedError';
  constructor() {
    super('');
  }
}
