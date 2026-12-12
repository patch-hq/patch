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

/**
 * The agent's process went while it was working on a turn. The turn is not over: what it had begun is owed
 * to a new process, so this ends only the record of the one that died, with nothing said to the person.
 */
export class TurnContinuedError extends Error {
  override readonly name = 'TurnContinuedError';
  constructor() {
    super('');
  }
}
