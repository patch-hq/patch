// What a surface does about the calls it is told of (spec/07 § A call is a
// record). A surface holds no call state of its own: it applies the records the
// host sends, and this works out, from them and from whether it has a line open,
// what the surface's audio must do. The same rules on every surface.

import { heldBy, type CallRecord, type CallSet } from './call-model.js';

/** The audio of one surface, which owns the line (the mic, the engines, the attempts and backoff). */
export interface CallDriver {
  /** The call the line is on, from the moment `dial` is called until it is hung up; null with none. */
  line(): { callId: string } | null;
  /** Open the line for the call: a new one, a redial after a drop, or a resume after a pause or a host restart. */
  dial(record: CallRecord): void;
  /** Stop the line and say nothing about it: the call is over, paused or someone else's now. */
  hangUp(): void;
}

export type CallAction = { kind: 'dial'; record: CallRecord } | { kind: 'hangUp' };

/** The line is wanted while its call is held by this surface and not paused. */
const wanted = (r: CallRecord): boolean => r.state !== 'paused' && r.state !== 'ringing';

export function reconcile(
  set: CallSet,
  surfaceId: string,
  line: { callId: string } | null,
): CallAction[] {
  const mine = heldBy(set, surfaceId).filter(wanted);
  if (line !== null) {
    // A call that ended, was moved, was paused, or is not in the set at all: its line is not wanted.
    return mine.some((r) => r.callId === line.callId) ? [] : [{ kind: 'hangUp' }];
  }
  return mine.slice(0, 1).map((record) => ({ kind: 'dial', record }));
}

/** Applies `reconcile` to a driver each time the set changes. */
export class CallController {
  constructor(
    private readonly driver: CallDriver,
    private readonly surfaceId: () => string,
  ) {}

  update(set: CallSet): void {
    for (const action of reconcile(set, this.surfaceId(), this.driver.line())) {
      if (action.kind === 'dial') this.driver.dial(action.record);
      else this.driver.hangUp();
    }
  }
}
