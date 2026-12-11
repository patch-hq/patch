// A choice the host has to confirm: the model, effort or account picked in a
// chat, or a send waiting for the host to show the turn running. The control
// reads the pending value, marked unsettled, until the host's own state agrees
// or the wait runs out. Each platform's hook owns the one timer and feeds this
// reducer, so the states and the timeouts are the same everywhere.

export type PendingConfirm<T> =
  | { status: 'idle' }
  | { status: 'pending'; value: T }
  | { status: 'settled'; value: T }
  | { status: 'failed'; value: T };

export type PendingConfirmEvent<T> =
  | { type: 'request'; value: T }
  /** The host's state now matches the pending value. */
  | { type: 'observed' }
  /** The wait ran out with the host silent. */
  | { type: 'expire' }
  /** Given up on by the user (Stop, a restore after a failed send). */
  | { type: 'clear' };

/** How long a model, effort or account change waits for the host's `chat.state`. A host too old to know the request never answers. */
export const CONFIRM_TIMEOUT_MS = 8000;

/** How long a send waits for the host to show the turn running. Events end the wait; this only bounds a host that stays silent. */
export const SEND_CONFIRM_TIMEOUT_MS = 10_000;

export const IDLE_CONFIRM: PendingConfirm<never> = { status: 'idle' };

export function pendingConfirmReduce<T>(
  state: PendingConfirm<T>,
  event: PendingConfirmEvent<T>,
): PendingConfirm<T> {
  switch (event.type) {
    case 'request':
      return { status: 'pending', value: event.value };
    case 'observed':
      return state.status === 'pending' ? { status: 'settled', value: state.value } : state;
    case 'expire':
      return state.status === 'pending' ? { status: 'failed', value: state.value } : state;
    case 'clear':
      return IDLE_CONFIRM;
  }
}

export function isPendingConfirm<T>(
  state: PendingConfirm<T>,
): state is { status: 'pending'; value: T } {
  return state.status === 'pending';
}
