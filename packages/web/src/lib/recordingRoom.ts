// A recording is not started with less than 50 MB of room in this browser's storage: it would stop part way
// and say so too late (spec/07 § Nothing said is lost).

export const MIN_FREE_BYTES = 50 * 1024 * 1024;

/** False when the browser says its storage has less than the minimum left. A browser that cannot say has room. */
export async function roomToRecord(): Promise<boolean> {
  const estimate = await navigator.storage?.estimate?.();
  if (estimate?.quota === undefined || estimate.usage === undefined) return true;
  return estimate.quota - estimate.usage >= MIN_FREE_BYTES;
}
