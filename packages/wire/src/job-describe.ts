// Human-readable renderers for a job's trigger, matching
// design/web-lo-fi-schedules.html (natural language — "weekdays at 8:57am",
// "After another job succeeds").
//
// A cron expression is stored EXACTLY as authored and evaluated in its own
// `trigger.timezone` (spec/08 § Cron); an absent zone means UTC. We render the
// field shape directly — a best-effort label for scannability, not a scheduler
// — and name the zone whenever it is not the reader's own, because "9am" on a
// row for a job that fires at 10:00 local is worse than no label at all.

import { describeCron } from './cron-describe.js';
import { cronZoneLabel, runtimeTimeZone } from './cron-tz.js';
import type { JobTrigger } from './jobs.js';
import { describeRecurrence } from './recurrence-describe.js';

// Natural-language label for a cron expression's fields, zone-agnostic.
//
// The phrasing itself lives in `@patch/wire`'s `describeCron` — ONE describer,
// shared with the web job editor and both mobile surfaces. There used to be
// three of them and they had drifted: this one only understood a fixed minute
// and hour, so 5 of the 16 distinct crons in the user's live fleet (the 5-minute
// tick, the every-4-hours deploy sweep, the 9am-10pm coach tick, the 7am-10pm
// half-hourly watcher, the four-times-a-day catchup) rendered as raw cron.
//
// The list's own contribution is the FALLBACK: wire returns '' rather than
// guess at a shape it cannot phrase, and a list cell wants a clearly-tagged
// raw expression there, not a blank.
export function cronLabel(expression: string): string {
  return describeCron(expression) || `cron · ${expression}`;
}

// Same FALLBACK contract as `cronLabel` above, for a recurrence trigger's
// RRULE: wire's `describeRecurrence` returns '' rather than guess at a shape
// it cannot phrase exactly, and a list cell wants a clearly-tagged raw RRULE
// there, not a blank.
export function recurrenceLabel(rrule: string): string {
  return describeRecurrence(rrule) || `recurrence · ${rrule}`;
}

/**
 * Natural-language label for any trigger.
 *
 * `viewerTimeZone` is the zone the reader is in; it defaults to this runtime's
 * and is injectable so tests don't depend on the box's `$TZ`. A cron label
 * gains a ` · <zone>` suffix only when the job's effective zone differs
 * from it — see `cronZoneLabel`. No suffix is the common case, so an ordinary
 * list stays as terse as it was.
 */
export function describeTrigger(
  trigger: JobTrigger,
  viewerTimeZone?: string,
  /** The sender of a webhook's address, a label from the presets, when the caller knows it. */
  sender?: string,
): string {
  switch (trigger.type) {
    case 'cron': {
      const zone = cronZoneLabel(trigger.timezone, viewerTimeZone ?? runtimeTimeZone());
      const label = cronLabel(trigger.expression);
      return zone === null ? label : `${label} · ${zone}`;
    }
    case 'webhook': {
      if (trigger.group !== undefined) return 'Request to a group';
      return sender ? `${sender} event` : 'Incoming request';
    }
    case 'follows':
      return trigger.on === 'any' ? 'After another job runs' : 'After another job succeeds';
    case 'recurrence': {
      const zone = cronZoneLabel(trigger.timezone, viewerTimeZone ?? runtimeTimeZone());
      const label = recurrenceLabel(trigger.rrule);
      return zone === null ? label : `${label} · ${zone}`;
    }
  }
}
