// One short phrase for when a job fires, for list rows and fact lines:
// "Mon 07:00", "Every 15 min", "Todoist". Anything this cannot say exactly
// falls through to the longer description in lib/jobDescribe.ts rather than
// guessing.

import type { JobTrigger } from '@patch/wire/jobs';
import { cronZoneLabel, runtimeTimeZone } from '@patch/wire';
import { describeTrigger } from '../../../lib/jobDescribe.js';
import { parseNaturalSchedule } from '../../../lib/naturalCron.js';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SOURCE: Record<string, string> = {
  github: 'GitHub',
  stripe: 'Stripe',
  todoist: 'Todoist',
};

const pad = (n: number): string => String(n).padStart(2, '0');
const isInt = (s: string): boolean => /^\d+$/.test(s);

function days(field: string): string | null {
  if (field === '*') return 'Daily';
  if (field === '1-5') return 'Weekdays';
  if (field === '0,6' || field === '6,0') return 'Weekends';
  const parts = field.split(',');
  if (!parts.every((p) => isInt(p) && Number(p) <= 7)) return null;
  return parts.map((p) => DAYS[Number(p) % 7]).join(' ');
}

/** The short form of a cron expression, or null when it is not one of the plain shapes. */
export function shortCron(expression: string): string | null {
  const f = expression.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [min, hour, dom, mon, dow] = f as [string, string, string, string, string];
  if (dom !== '*' || mon !== '*') return null;
  const step = /^\*\/(\d+)$/.exec(min);
  if (step && hour === '*' && dow === '*') return `Every ${step[1]} min`;
  const hourStep = /^\*\/(\d+)$/.exec(hour);
  if (min === '0' && hourStep && dow === '*') return `Every ${hourStep[1]} h`;
  if (!isInt(min) || !isInt(hour)) return null;
  const day = days(dow);
  return day === null ? null : `${day} ${pad(Number(hour))}:${pad(Number(min))}`;
}

export function shortSchedule(trigger: JobTrigger, viewerTimeZone?: string): string {
  switch (trigger.type) {
    case 'cron': {
      const short = shortCron(trigger.expression);
      if (short === null) return describeTrigger(trigger, viewerTimeZone);
      const zone = cronZoneLabel(trigger.timezone, viewerTimeZone ?? runtimeTimeZone());
      return zone === null ? short : `${short} · ${zone}`;
    }
    case 'webhook':
      return SOURCE[trigger.scheme] ?? 'Webhook';
    case 'follows':
      return trigger.on === 'any' ? 'After a run' : 'After success';
    case 'tap':
      return 'Webhook tap';
    case 'recurrence':
      return describeTrigger(trigger, viewerTimeZone);
  }
}

/**
 * The cron trigger a schedule box's text means, or null when the local parser
 * cannot say. The caller then offers the AI translate, which returns an RRULE.
 * A zone is written only when it is not UTC, which is what an absent one means.
 */
export function triggerFromText(text: string, timezone: string): JobTrigger | null {
  const expression = parseNaturalSchedule(text);
  if (expression === null) return null;
  return { type: 'cron', expression, ...(timezone !== 'UTC' ? { timezone } : {}) };
}

/** A schedule box holding words the local parser cannot read: an edit that is not yet a trigger. */
export function scheduleUnreadable(draft: {
  schedule: { text: string };
  trigger: JobTrigger;
}): boolean {
  const { trigger, schedule } = draft;
  return (
    (trigger.type === 'cron' || trigger.type === 'recurrence') &&
    schedule.text !== '' &&
    triggerFromText(schedule.text, trigger.timezone ?? 'UTC') === null
  );
}
