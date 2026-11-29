// The one place a moment from another chat becomes text an agent can read or a
// voice can say (spec/07 § Times in what the voice and the Manager read). Every
// tool that shows another chat's record — the voice's find_chats / chat_status
// and its pushed replies, the cross-chat MCP tools — goes through here, so a
// time never reaches an agent as a bare number or a bare "9 minutes ago".

/** The zone times are told in: this host's own. */
export function hostTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

interface Wall {
  year: string;
  month: string;
  day: string;
  weekday: string;
  hour: string;
  minute: string;
}

function wall(at: number, timeZone: string): Wall {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hourCycle: 'h23',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(at));
  const get = (t: string): string => parts.find((p) => p.type === t)!.value;
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    weekday: get('weekday'),
    hour: get('hour'),
    minute: get('minute'),
  };
}

/** How far from `now`, in words a voice says: "9 min ago", "in 5 min". */
export function relativeWords(ms: number): string {
  const future = ms < 0;
  const abs = Math.abs(ms);
  const min = Math.round(abs / 60_000);
  let span: string;
  if (min < 1) return 'just now';
  if (min < 60) span = `${min} min`;
  else {
    const h = Math.round(min / 60);
    span = h < 48 ? `${h} h` : `${Math.round(h / 24)} days`;
  }
  return future ? `in ${span}` : `${span} ago`;
}

/** The clock time, with the day when it is not today: "08:14", "Friday 27 November 08:14". */
export function spokenClock(at: number, now: number, timeZone: string = hostTimeZone()): string {
  const w = wall(at, timeZone);
  const n = wall(now, timeZone);
  const clock = `${w.hour}:${w.minute}`;
  if (w.year === n.year && w.month === n.month && w.day === n.day) return clock;
  const year = w.year === n.year ? '' : ` ${w.year}`;
  return `${w.weekday} ${w.day} ${w.month}${year} ${clock}`;
}

/** The current moment with its day, so an agent can place every other time against it: "Sunday 29 November 08:14". */
export function spokenNow(now: number, timeZone: string = hostTimeZone()): string {
  const w = wall(now, timeZone);
  return `${w.weekday} ${w.day} ${w.month} ${w.hour}:${w.minute}`;
}

/** A moment as an agent is told it: the clock time, then how long ago: "08:14, 9 min ago". */
export function spokenTime(at: number, now: number, timeZone: string = hostTimeZone()): string {
  return `${spokenClock(at, now, timeZone)}, ${relativeWords(now - at)}`;
}

/** The names a record gives a moment (ms epoch); each gets a sibling `<name>Spoken`. */
const TIME_KEYS = ['ts', 'createdAt', 'lastUpdated', 'at', 'start', 'end'] as const;

/**
 * A copy of a tool's JSON answer with every moment in it also told in words:
 * `{ ts: 1700000000000 }` becomes `{ ts: 1700000000000, tsSpoken: "08:14, 9 min ago" }`,
 * at any depth, so a list, a record page or a chat state needs no code of its own.
 */
export function withSpokenTimes<T>(payload: T, now: number, timeZone: string = hostTimeZone()): T {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v === null || typeof v !== 'object') return v;
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      out[k] = walk(val);
      if ((TIME_KEYS as readonly string[]).includes(k) && typeof val === 'number') {
        out[`${k}Spoken`] = spokenTime(val, now, timeZone);
      }
    }
    return out;
  };
  return walk(payload) as T;
}
