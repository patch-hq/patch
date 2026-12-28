// The "When" half of the job form: which of the choices a job's trigger, check
// and `oneOff` flag amount to, and the moves between them.
//
//   Job:         Repeats | One-off
//   Repeats:     Starts from  Schedule | Webhook         (a job that follows another is read as "follows")
//                Run          Every time | Check passes
//   One-off:     Runs when    Set time | Check passes | Webhook
//
// Everything is a view over the stored fields, so opening a job changes
// nothing. A job that fits no choice (a one-off on a recurrence, say) is read as
// `once-other`: it opens, shows its schedule box, and saves unchanged. Each move
// puts the shape it leaves into `draft.form` and takes back what that shape had
// last time, so typed text (the check, the date, the schedule) survives going
// back and forth.
//
// EVERYTHING THE WEB AND PHONE JOB FORMS NEED (all exported from '@patch/client'
// and pure: a function takes a JobDraft and gives back a new one, or a reading)
//
//   Start      blankDraft, draftFromJob, newDraft          (draft.ts)
//   When       choiceOf, shapeOf, showsScheduleBox, showsCheck,
//              setKind, setStartsFrom, setRunsWhen, setRun     (this file)
//              onceTime, setOnceDate, setOnceTime, defaultDay  (a one-off at a time)
//              checkEvery, checkEveryText, setCheckEvery       (a one-off check)
//   Schedule   scheduleBoxText, setScheduleText, setScheduleRaw, scheduleRaw,
//              setScheduleZone, parseSchedule, scheduleSummary, nextRun, whenWords (scheduleBox.ts)
//   Check      withGateCommand, withGatePlace, gateElsewhere, gateTestView  (gate.ts)
//              api.testGate({ gate })                                       (rest/endpoints/jobs.ts)
//   Active     activeTime, setDays, toggleWeekday, setHours, setHoursBetween,
//   time       setFirstDay, setLastDay, WEEKDAYS, hasLimits     (activeTime.ts)
//   Running    runningMode, runningOptions, queueSettings, appendSettings,
//              setRunningMode, setAtATime, setQueueKey, setIdleMinutes,
//              setAgeMinutes, setRuns, setWhenFinished          (running.ts)
//   Values     insertValues, insertValue, unknownNames, previewPrompt,
//              templateProblem, candidates, keyText             (values.ts)
//   Action     withAction, withChatMode, withActionKind, withModel  (actionEdit.ts;
//              a check placed where the action was follows it)
//   Save       validateDraft(draft, jobs, { zone, now, last }), toBody, saveJob, isDirty
//   Runs       runWords, RUN_LABEL                              (runWording.ts)
//
// Every function that reads the clock or the zone takes a `FormContext`
// ({ zone: the account's zone, now?, where? }) so tests and previews can pin it.

import type { Job, JobTrigger } from '@patch/wire/jobs';
import { blankAddress } from './webhookCheck.js';
import { defaultCron, type JobDraft } from './draft.js';
import { blankGate, placeOf, type Place } from './gate.js';
import type { Shape, ShapeSource, StashedGate } from './formState.js';
import { withRunningDefault } from './running.js';
import {
  addDays,
  formatDay,
  isRealDate,
  parseClock,
  parseDay,
  wallOf,
  wallToInstant,
  zoneOrUtc,
} from './time.js';

/** What the form needs to know of the world: the account's zone, and the time. */
export interface FormContext {
  /** The account's zone; '' when none is set (read as UTC, as the wire does). */
  zone: string;
  /** Epoch ms; defaults to now. Tests pass it. */
  now?: number;
  /** Where a new check goes for a job whose action names no place of its own. */
  where?: Place;
}

export const nowOf = (ctx: FormContext): number => ctx.now ?? Date.now();

// ------------------------------------------------------------ reading

const isPlain = (s: string): boolean => /^\d+$/.test(s);

/** `m h d M *` with every field a plain number: the cron a one-off time is stored as. */
export function exactMinute(
  expression: string,
): { min: number; h: number; day: number; month: number } | null {
  const f = expression.trim().split(/\s+/);
  if (f.length !== 5 || !f.slice(0, 4).every(isPlain) || f[4] !== '*') return null;
  const [min, h, day, month] = f.slice(0, 4).map(Number) as [number, number, number, number];
  if (min > 59 || h > 23 || month < 1 || month > 12 || day < 1) return null;
  // 29 February is a real day, in leap years; 30 February and 31 April never are.
  const dim = new Date(Date.UTC(2024, month, 0)).getUTCDate();
  return day <= dim ? { min, h, day, month } : null;
}

export function shapeOfJob(job: ShapeSource): Shape {
  const { trigger } = job;
  if (!job.oneOff) {
    return trigger.type === 'webhook'
      ? 'repeat-webhook'
      : trigger.type === 'follows'
        ? 'repeat-follows'
        : 'repeat-schedule';
  }
  if (trigger.type === 'webhook') return 'once-webhook';
  if (trigger.type === 'follows') return 'once-other';
  if (job.gate) return 'once-check';
  if (trigger.type === 'cron' && exactMinute(trigger.expression)) return 'once-time';
  return 'once-other';
}

/** Which choice the draft is on. */
export function shapeOf(draft: JobDraft): Shape {
  return shapeOfJob({ trigger: draft.trigger, gate: draft.gate, oneOff: draft.oneOff });
}

export interface Choice {
  kind: 'repeats' | 'oneOff';
  /** Repeats only. `follows` has no button: the job runs after another job. */
  startsFrom: 'schedule' | 'webhook' | 'follows' | null;
  /** One-off only. `other` has no button: a one-off the form cannot show as a time or a check. */
  runsWhen: 'time' | 'check' | 'webhook' | 'other' | null;
  /** The "Run" row, repeats only. */
  run: 'always' | 'check' | null;
}

export function choiceOf(draft: JobDraft): Choice {
  const shape = shapeOf(draft);
  if (shape.startsWith('repeat-')) {
    return {
      kind: 'repeats',
      startsFrom: shape.slice(7) as 'schedule' | 'webhook' | 'follows',
      runsWhen: null,
      run: draft.gate ? 'check' : 'always',
    };
  }
  return {
    kind: 'oneOff',
    startsFrom: null,
    runsWhen: shape.slice(5) as 'time' | 'check' | 'webhook' | 'other',
    run: null,
  };
}

/** Does the form show a schedule box? (Repeats on a schedule, a one-off check, or a one-off it cannot show otherwise.) */
export function showsScheduleBox(draft: JobDraft): boolean {
  const s = shapeOf(draft);
  return (
    s === 'repeat-schedule' ||
    s === 'once-other' ||
    (s === 'once-check' && checkEvery(draft) === null)
  );
}

/** Does the form show the check box? */
export function showsCheck(draft: JobDraft): boolean {
  return draft.gate !== null && shapeOf(draft) !== 'once-webhook';
}

// ------------------------------------------------------------ moving

function defaultSnapshot(target: Shape, draft: JobDraft, ctx: FormContext): JobDraft['trigger'] {
  const zone = ctx.zone;
  switch (target) {
    case 'repeat-schedule':
      return defaultCron(zone);
    case 'once-check': {
      const typed = draft.form.once?.every;
      const n = typed ? parseMinutes(typed) : null;
      return (
        (n !== null ? everyTrigger(n, draft.trigger, zone) : null) ??
        (everyTrigger(5, draft.trigger, zone) as JobTrigger)
      );
    }
    case 'once-time': {
      const typed = draft.form.once;
      const date = typed?.date && parseDay(typed.date) ? typed.date : defaultDay(ctx);
      const time = typed?.time && parseClock(typed.time) ? typed.time : '09:00';
      return timeTrigger(date, time, draft.trigger, zone) as JobTrigger;
    }
    case 'repeat-webhook':
    case 'once-webhook':
      return { type: 'webhook', address: '' };
    case 'repeat-follows':
    case 'once-other':
      return draft.trigger;
  }
}

function restoreGate(stash: StashedGate, draft: JobDraft): NonNullable<JobDraft['gate']> {
  const place = placeOf(draft.action);
  return stash.followed && place ? { ...stash.gate, ...place } : stash.gate;
}

/** Take the draft to `target`, remembering what it leaves and recalling what the target held. */
function moveTo(draft: JobDraft, target: Shape, ctx: FormContext): JobDraft {
  const from = shapeOf(draft);
  if (from === target) return draft;
  const form = draft.form;
  const left = {
    trigger: draft.trigger,
    address: draft.address,
    scheduleText: draft.schedule.text,
  };
  const snapshots = { ...form.snapshots, [from]: left };
  const base = draft.base;
  const remembered =
    snapshots[target] ??
    (base && shapeOfJob(base) === target
      ? { trigger: base.trigger, address: null, scheduleText: '' }
      : undefined);
  const trigger = remembered?.trigger ?? defaultSnapshot(target, draft, ctx);
  const address =
    remembered !== undefined
      ? remembered.address
      : trigger.type === 'webhook' && trigger.address === ''
        ? blankAddress()
        : null;

  // The check: one-off "check" and the repeating shapes carry it, the others have none.
  let gate = draft.gate;
  let stash = form.gate;
  const repeating = target.startsWith('repeat-');
  if (target === 'once-check') {
    gate = gate ?? (stash ? restoreGate(stash, draft) : blankGate(draft, ctx.where));
    stash = null;
  } else if (repeating) {
    if (gate === null && stash?.on) {
      gate = restoreGate(stash, draft);
      stash = null;
    }
  } else if (
    target !== 'once-other' &&
    gate !== null &&
    // A job stored as a one-off webhook with a check the form does not show keeps it when the form comes back to that shape.
    !(base && base.gate && shapeOfJob(base) === target)
  ) {
    const place = placeOf(draft.action);
    stash = {
      gate,
      followed: place !== null && place.hostId === gate.hostId && place.folder === gate.folder,
      on: true,
    };
    gate = null;
  }

  const kind = repeating ? 'repeat' : 'once';
  const fromKind = from.startsWith('repeat-') ? 'repeat' : 'once';
  return withRunningDefault({
    ...draft,
    oneOff: !repeating,
    trigger,
    address,
    schedule: { text: remembered?.scheduleText ?? '' },
    gate,
    form: {
      ...form,
      snapshots,
      gate: stash,
      last: { ...form.last, [fromKind]: from, [kind]: target },
    },
  });
}

/** "Repeats" or "One-off". */
export function setKind(draft: JobDraft, kind: 'repeats' | 'oneOff', ctx: FormContext): JobDraft {
  if (choiceOf(draft).kind === kind) return draft;
  const { last } = draft.form;
  if (kind === 'repeats') {
    return moveTo(
      draft,
      last.repeat ?? (draft.trigger.type === 'webhook' ? 'repeat-webhook' : 'repeat-schedule'),
      ctx,
    );
  }
  return moveTo(
    draft,
    last.once ??
      (draft.trigger.type === 'webhook' ? 'once-webhook' : draft.gate ? 'once-check' : 'once-time'),
    ctx,
  );
}

/** "Starts from", on a repeating job. */
export function setStartsFrom(
  draft: JobDraft,
  startsFrom: 'schedule' | 'webhook',
  ctx: FormContext,
): JobDraft {
  if (draft.oneOff) throw new Error('setStartsFrom: a one-off has no "Starts from"');
  return moveTo(draft, `repeat-${startsFrom}`, ctx);
}

/** "Runs when", on a one-off. */
export function setRunsWhen(
  draft: JobDraft,
  runsWhen: 'time' | 'check' | 'webhook',
  ctx: FormContext,
): JobDraft {
  if (!draft.oneOff) throw new Error('setRunsWhen: a repeating job has no "Runs when"');
  return moveTo(draft, `once-${runsWhen}`, ctx);
}

/** "Run", on a repeating job: every time, or only when the check passes. The check's text is kept either way. */
export function setRun(draft: JobDraft, run: 'always' | 'check', ctx: FormContext): JobDraft {
  if (draft.oneOff) throw new Error('setRun: a one-off has no "Run" row');
  const form = draft.form;
  if (run === 'always') {
    if (draft.gate === null) return draft;
    const place = placeOf(draft.action);
    const followed =
      place !== null && place.hostId === draft.gate.hostId && place.folder === draft.gate.folder;
    return withRunningDefault({
      ...draft,
      gate: null,
      form: { ...form, gate: { gate: draft.gate, followed, on: false } },
    });
  }
  if (draft.gate !== null) return draft;
  const gate = form.gate ? restoreGate(form.gate, draft) : blankGate(draft, ctx.where);
  return withRunningDefault({ ...draft, gate, form: { ...form, gate: null } });
}

// ------------------------------------------------------------ one-off time

const everyTrigger = (minutes: number, like: JobTrigger, zone: string): JobTrigger | null => {
  const expression = everyExpression(minutes);
  if (expression === null) return null;
  const tz =
    like.type === 'cron' ? like.timezone : zone === '' || zone === 'UTC' ? undefined : zone;
  return { type: 'cron', expression, ...(tz !== undefined ? { timezone: tz } : {}) };
};

const timeTrigger = (
  date: string,
  time: string,
  like: JobTrigger,
  zone: string,
): JobTrigger | null => {
  const day = parseDay(date);
  const clock = parseClock(time);
  if (!day || !clock) return null;
  const tz =
    like.type === 'cron' ? like.timezone : zone === '' || zone === 'UTC' ? undefined : zone;
  return {
    type: 'cron',
    expression: `${clock.min} ${clock.h} ${day.d} ${day.m} *`,
    ...(tz !== undefined ? { timezone: tz } : {}),
  };
};

/** Tomorrow, by the wall calendar of the account's zone. */
export function defaultDay(ctx: FormContext): string {
  return addDays(wallOf(nowOf(ctx), zoneOrUtc(ctx.zone)).day, 1);
}

/** The zone a one-off's time is read in: the trigger's own, else the account's. */
export function onceZone(draft: JobDraft, ctx: FormContext): string {
  return draft.trigger.type === 'cron' ? zoneOrUtc(draft.trigger.timezone) : zoneOrUtc(ctx.zone);
}

/**
 * The date and time of a one-off set for a time. Typed text wins, even when it
 * is not yet a date; otherwise it is read from the cron: its next occurrence,
 * since a cron carries no year. Null when the draft is not a one-off time.
 */
export function onceTime(draft: JobDraft, ctx: FormContext): { date: string; time: string } | null {
  if (shapeOf(draft) !== 'once-time') return null;
  const typed = draft.form.once;
  const read = timeOfTrigger(draft.trigger, nowOf(ctx));
  const date = typed?.date ?? read?.date ?? '';
  const time = typed?.time ?? read?.time ?? '';
  return { date, time };
}

export function timeOfTrigger(t: JobTrigger, now: number): { date: string; time: string } | null {
  const parts = t.type === 'cron' ? exactMinute(t.expression) : null;
  if (!parts || t.type !== 'cron') return null;
  const zone = zoneOrUtc(t.timezone);
  const time = `${String(parts.h).padStart(2, '0')}:${String(parts.min).padStart(2, '0')}`;
  const year = Number(wallOf(now, zone).day.slice(0, 4));
  // A 29 February is only a real day every fourth year, so look a few years ahead.
  for (let y = year; y <= year + 8; y += 1) {
    const date = formatDay({ y, m: parts.month, d: parts.day });
    if (!isRealDate(date)) continue;
    const at = wallToInstant(date, time, zone);
    if (at !== null && at > now) return { date, time };
  }
  return { date: formatDay({ y: year, m: parts.month, d: parts.day }), time };
}

const typedOnce = (draft: JobDraft): NonNullable<JobDraft['form']['once']> =>
  draft.form.once ?? { date: null, time: null, every: null };

function withOnce(
  draft: JobDraft,
  once: NonNullable<JobDraft['form']['once']>,
  ctx: FormContext,
): JobDraft {
  const next = { ...draft, form: { ...draft.form, once } };
  const shape = shapeOf(draft);
  if (shape === 'once-time') {
    const at = onceTime(next, ctx);
    const t = at ? timeTrigger(at.date, at.time, draft.trigger, ctx.zone) : null;
    return t ? { ...next, trigger: t } : next;
  }
  if (shape === 'once-check') {
    const minutes = once.every === null ? null : parseMinutes(once.every);
    const t = minutes === null ? null : everyTrigger(minutes, draft.trigger, ctx.zone);
    return t ? { ...next, trigger: t } : next;
  }
  return next;
}

/** The date of a one-off time, `YYYY-MM-DD`. Anything else is held as typed and shown as a problem, never dropped. */
export function setOnceDate(draft: JobDraft, date: string, ctx: FormContext): JobDraft {
  return withOnce(draft, { ...typedOnce(draft), date }, ctx);
}

/** The time of a one-off time, `HH:MM`. */
export function setOnceTime(draft: JobDraft, time: string, ctx: FormContext): JobDraft {
  return withOnce(draft, { ...typedOnce(draft), time }, ctx);
}

// ------------------------------------------------------------ one-off check

/** Minutes between checks for the cron forms "every N minutes" and "every N hours", else null. */
export function checkEvery(draft: JobDraft): number | null {
  const typed = draft.form.once?.every;
  if (typed !== null && typed !== undefined && shapeOf(draft) === 'once-check') {
    return parseMinutes(typed);
  }
  const t = draft.trigger;
  return t.type === 'cron' ? everyOfExpression(t.expression) : null;
}

/** The number a person typed, as whole minutes; null for anything else. */
export function parseMinutes(text: string): number | null {
  return /^\d+$/.test(text.trim()) && Number(text) >= 1 ? Number(text) : null;
}

export function everyOfExpression(expression: string): number | null {
  const f = expression.trim().split(/\s+/);
  if (f.length !== 5 || f.slice(2).some((x) => x !== '*')) return null;
  const [min, hour] = f as [string, string];
  if (min === '*' && hour === '*') return 1;
  const step = /^\*\/(\d+)$/.exec(min);
  if (step && hour === '*') return Number(step[1]);
  if (min === '0' && hour === '*') return 60;
  const hourStep = /^\*\/(\d+)$/.exec(hour);
  if (min === '0' && hourStep) return Number(hourStep[1]) * 60;
  return null;
}

/** The cron for "every N minutes", or null when that cannot be said evenly in cron. */
export function everyExpression(minutes: number): string | null {
  if (!Number.isInteger(minutes) || minutes < 1) return null;
  if (minutes < 60)
    return 60 % minutes === 0 ? (minutes === 1 ? '* * * * *' : `*/${minutes} * * * *`) : null;
  if (minutes % 60 !== 0) return null;
  const hours = minutes / 60;
  if (hours === 1) return '0 * * * *';
  return hours < 24 && 24 % hours === 0 ? `0 */${hours} * * *` : null;
}

/** "Check every N minutes": the text as typed is kept; the trigger follows it once it says something cron can. */
export function setCheckEvery(draft: JobDraft, text: string, ctx: FormContext): JobDraft {
  if (shapeOf(draft) !== 'once-check')
    throw new Error('setCheckEvery: the job is not a one-off check');
  return withOnce(draft, { ...typedOnce(draft), every: text }, ctx);
}

/** The "Check every" box's text. */
export function checkEveryText(draft: JobDraft): string {
  const typed = draft.form.once?.every;
  if (typed !== null && typed !== undefined && shapeOf(draft) === 'once-check') return typed;
  const n = checkEvery(draft);
  return n === null ? '' : String(n);
}

/** What `job` reads as, for code that only has the stored job. */
export const shapeOfStored = (job: Job): Shape => shapeOfJob(job);
