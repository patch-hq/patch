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
