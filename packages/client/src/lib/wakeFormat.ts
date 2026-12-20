// How a wake or a recurring interval reads: `in 5m 30s`, `now`, `1h 30m`.

/**
 * Humanise the wait until `fireAt`. Coarse-to-fine so the bar reads naturally at
 * any horizon: `3h 4m`, `9m`, `2m 5s`, `45s`. Seconds are shown only under an
 * hour (a 3-hour countdown ticking seconds is noise), and a wake whose time has
 * passed but whose turn hasn't landed yet reads `now` rather than a negative or
 * a stale number — the host delivers it imminently (or on the next boot).
 */
export function formatWakeCountdown(msRemaining: number): string {
  if (msRemaining <= 0) return 'now';
  const totalSec = Math.ceil(msRemaining / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `in ${h}h ${m}m`;
  if (m > 0 && s > 0) return `in ${m}m ${s}s`;
  if (m > 0) return `in ${m}m`;
  return `in ${s}s`;
}

/**
 * Humanise a recurring interval for the "loops every …" label: `5m`, `1h 30m`,
 * `45s`. Unlike `formatWakeCountdown` this has no "now"/"in" framing — it
 * names a fixed cadence, not a countdown — and always shows the coarsest two
 * units rather than dropping seconds only under an hour, since an interval
 * (unlike a one-off wait) is worth reading precisely at any size.
 */
export function formatEvery(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return s > 0 ? `${m}m ${s}s` : `${m}m`;
  return `${s}s`;
}
