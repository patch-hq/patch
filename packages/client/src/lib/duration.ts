import { count } from '@patch/wire';

/**
 * A length of time. `clock` is a countdown face (`1:02:05`, `0:05`), rounded up so the last
 * second shown is one still left; `elapsed` is the same face counting up, rounded down. `words` is a sentence a person reads while stuck
 * (`1 hour 3 minutes`), minutes kept beside hours and days beside hours.
 */
export function formatDuration(ms: number, style: 'clock' | 'elapsed' | 'words'): string {
  if (style === 'words') return words(ms);
  return style === 'clock' ? clock(ms) : elapsed(ms);
}

/** Time already spent, `0:24` or `1:02:33`, rounded down so it never runs ahead. */
function elapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return clockFace(total);
}

function clock(ms: number): string {
  return clockFace(Math.max(0, Math.ceil(ms / 1000)));
}

function clockFace(total: number): string {
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const two = (n: number): string => String(n).padStart(2, '0');
  return h > 0 ? `${String(h)}:${two(m)}:${two(total % 60)}` : `${String(m)}:${two(total % 60)}`;
}

function words(ms: number): string {
  if (ms <= 0) return 'any moment now';
  const totalMinutes = Math.ceil(ms / 60_000);
  if (totalMinutes < 60) {
    return totalMinutes <= 1 ? 'less than a minute' : count(totalMinutes, 'minute');
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const restHours = hours % 24;
    return restHours === 0
      ? count(days, 'day')
      : `${count(days, 'day')} ${count(restHours, 'hour')}`;
  }
  return minutes === 0
    ? count(hours, 'hour')
    : `${count(hours, 'hour')} ${count(minutes, 'minute')}`;
}
