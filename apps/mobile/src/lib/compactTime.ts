// A time sized for a row's right-hand slot, past or future: `14:00` today, a bare
// weekday within the six days either side of today (a week out would name today),
// `30 Sep` beyond.

const DAY = 24 * 60 * 60_000;

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sept',
  'Oct',
  'Nov',
  'Dec',
];
const pad = (n: number) => String(n).padStart(2, '0');

// Formatted by hand, not Intl: the output must not depend on the device or CI locale.
export function compactTime(at: number, now: number = Date.now()): string {
  const d = new Date(at);
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const days = Math.floor((at - startOfToday.getTime()) / DAY);
  if (days === 0) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (days > -7 && days < 7) return DAYS[d.getDay()]!;
  return `${d.getDate()} ${MONTHS[d.getMonth()]!}`;
}
