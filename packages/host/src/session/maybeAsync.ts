/** A step that took no time returns its value; one that did returns a promise of it. */
export type MaybeAsync<T> = T | Promise<T>;

/** Run `next` with the value of `step` once it is there, without making a step that was instant wait. */
export function andThen<T, U>(
  step: MaybeAsync<T>,
  next: (value: T) => MaybeAsync<U>,
): MaybeAsync<U> {
  return step instanceof Promise ? step.then(next) : next(step);
}
