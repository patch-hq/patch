// A time sized for a row's right-hand slot, past or future: `14:00` today, a bare
// weekday within the six days either side of today (a week out would name today),
// `30 Sep` beyond.

const DAY = 24 * 60 * 60_000;

export function compactTime(at: number, now: number = Date.now()): string {
  const d = new Date(at);
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const days = Math.floor((at - startOfToday.getTime()) / DAY);
  if (days === 0) return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (days > -7 && days < 7) return d.toLocaleDateString(undefined, { weekday: 'short' });
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
