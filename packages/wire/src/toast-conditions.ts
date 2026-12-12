// Connection-level conditions and the failures they cause (spec/14 § Toasts,
// spec/15 § Toasts). The one rule both toast stores (web and the phone) follow:
// while a condition is up, a failure it causes is part of it, not a toast of its
// own. One "Server out of date" says why loading failed; a "Couldn't load
// settings — unauthenticated" beside it repeats the symptom as a second problem.

/** A condition a toast reports for as long as it lasts. */
export type ToastCondition = 'serverTooOld';

/**
 * The failures each condition causes, by HTTP status. A server too old to
 * renew this device's expired credential answers every authenticated call 401.
 */
const CAUSES: Record<ToastCondition, (status: number) => boolean> = {
  serverTooOld: (status) => status === 401,
};

/** The HTTP status a failure carries (`ApiError.status`), if it is an HTTP answer. */
export function failureStatus(failure: unknown): number | undefined {
  if (typeof failure !== 'object' || failure === null || !('status' in failure)) return undefined;
  const status = (failure as { status: unknown }).status;
  return typeof status === 'number' ? status : undefined;
}

/** The active condition that caused a failure with this status, or null when none did. */
export function conditionCausing(
  conditions: readonly ToastCondition[],
  status: number | undefined,
): ToastCondition | null {
  if (status === undefined) return null;
  return conditions.find((c) => CAUSES[c](status)) ?? null;
}
