// Validation is the wire's own schema run on the body a save would send; this
// file only says which form field each schema issue belongs to, and adds the
// few rules the schema cannot express (they read other jobs, or two fields at
// once). Anything it cannot place lands on the form as a whole.

import { JobCreateBody, JobPatchBody, type Job, type WebhookLast } from '@patch/wire/jobs';
import type { JobDraft } from './draft.js';
import {
  everyExpression,
  nowOf,
  onceTime,
  onceZone,
  timeOfTrigger,
  parseMinutes,
  shapeOf,
  type FormContext,
} from './form.js';
import { gateElsewhere } from './gate.js';
import { scheduleUnreadable } from './schedule.js';
import { isRealDate, parseClock, wallToInstant } from './time.js';
import { toBody } from './toBody.js';
import { templateProblem, unknownNames } from './values.js';

export type FieldKey =
  | 'name'
  | 'group'
  | 'schedule'
  | 'webhook'
  | 'address'
  | 'follows'
  | 'dates'
  | 'filter'
  | 'folder'
  | 'chat'
  | 'instructions'
  | 'command'
  | 'model'
  | 'gate'
  | 'when'
  | 'every'
  | 'window'
  | 'days'
  | 'hours'
  | 'queueKey'
  | 'concurrency'
  | 'timeout'
  | 'queueing'
  | 'loop'
  | 'goals'
  | 'form';

/** The part of a schema issue this file reads. */
interface Issue {
  path: ReadonlyArray<string | number>;
  message: string;
  code: string;
  type?: string;
  minimum?: unknown;
}

export type Problems = Partial<Record<FieldKey, string>>;

/** First matching prefix wins; a path nothing matches is a form-level problem. */
const FIELD_BY_PATH: ReadonlyArray<readonly [prefix: string, key: FieldKey]> = [
  ['name', 'name'],
  ['group', 'group'],
  ['trigger.check', 'webhook'],
  ['trigger.addressName', 'address'],
  ['trigger.address', 'address'],
  ['trigger.handshake', 'webhook'],
  ['trigger.secret', 'webhook'],
  ['trigger.path', 'webhook'],
  ['trigger.jobId', 'follows'],
  ['trigger', 'schedule'],
  ['filter', 'filter'],
  ['gate', 'gate'],
  ['window.days', 'days'],
  ['window.start', 'hours'],
  ['window.end', 'hours'],
  ['window', 'window'],
  ['queueing.key', 'queueKey'],
  ['concurrency', 'concurrency'],
  ['timeoutMinutes', 'timeout'],
  ['queueing', 'queueing'],
  ['action.hostId', 'folder'],
  ['action.folder', 'folder'],
  ['action.chatId', 'chat'],
  ['action.key', 'chat'],
  ['action.skill', 'instructions'],
  ['action.prompt', 'instructions'],
  ['action.command', 'command'],
  ['action.timeoutMs', 'command'],
  ['action.model', 'model'],
  ['action.loop', 'loop'],
  ['action.goals', 'goals'],
];

function fieldOf(issue: Issue, draft: JobDraft): FieldKey {
  const path = issue.path.join('.');
  // A union that rejects a trigger reports it at `trigger` itself: it belongs to whatever kind of trigger the form holds.
  if (path === 'trigger') {
    const { type } = draft.trigger;
    return type === 'webhook' ? 'address' : type === 'follows' ? 'follows' : 'schedule';
  }
  // A check that runs where the job does has no place of its own to complain about.
  if ((path === 'gate.hostId' || path === 'gate.folder') && !gateElsewhere(draft)) return 'folder';
  const hit = FIELD_BY_PATH.find(([prefix]) => path === prefix || path.startsWith(`${prefix}.`));
  if (!hit) return 'form';
  return hit[1];
}

function messageOf(issue: Issue): string {
  const path = issue.path.join('.');
  if (path === 'gate.command') return 'Add the check';
  if (path === 'action.skill' && issue.code === 'custom') return 'Write a prompt or choose a skill';
  if (path === 'window.end' && /same time/.test(issue.message))
    return 'Start and end are the same time';
  if (issue.code === 'too_small' && issue.type === 'string' && issue.minimum === 1)
    return 'Required';
  return issue.message;
}

type TriggerOf = Pick<Job, 'id' | 'trigger'>;

/** Does following `targetId` lead back to `selfId`? */
function followsLoop(selfId: string, targetId: string, jobs: ReadonlyArray<TriggerOf>): boolean {
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const seen = new Set<string>();
  for (let id: string | undefined = targetId; id !== undefined && !seen.has(id); ) {
    if (id === selfId) return true;
    seen.add(id);
    const t: Job['trigger'] | undefined = byId.get(id)?.trigger;
    id = t?.type === 'follows' ? t.jobId : undefined;
  }
  return false;
}

/** What validation needs beyond the draft: the account's zone and the time (for dates), and the last request (for suggestions). */
export interface ValidateContext extends Partial<FormContext> {
  last?: WebhookLast;
}

/** The one-off time's own problems: a date that is not a day, a clock time that does not exist, one in the past or over a year away. */
function onceTimeProblem(draft: JobDraft, ctx: FormContext): string | null {
  if (shapeOf(draft) !== 'once-time') return null;
  const at = onceTime(draft, ctx);
  if (!at || at.date === '') return 'Pick a date';
  if (!isRealDate(at.date)) return 'Not a date that exists';
  if (at.time === '' || parseClock(at.time) === null) return 'Pick a time';
  const zone = onceZone(draft, ctx);
  const instant = wallToInstant(at.date, at.time, zone);
  if (instant === null) return 'That time does not exist on that day: the clocks go forward';
  const now = nowOf(ctx);
  if (instant <= now) return 'That time has passed';
  // A cron has no year, so it fires on the first such day to come: any later one would fire early.
  const first = timeOfTrigger(draft.trigger, now);
  if (first && first.date !== at.date) return 'Pick a day within the next year';
  return null;
}

function everyProblem(draft: JobDraft): string | null {
  if (shapeOf(draft) !== 'once-check') return null;
  const typed = draft.form.once?.every;
  if (typed === null || typed === undefined) return null;
  const n = parseMinutes(typed);
  if (n === null) return 'Enter a number of minutes';
  return everyExpression(n) === null
    ? 'Use minutes that fit evenly into an hour (1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30), or whole hours that fit into a day'
    : null;
}

/** A template this job cannot fill: does not parse, or names a value the job does not have. Only text the person changed is held to the second. */
function templateProblems(draft: JobDraft, ctx: ValidateContext): Problems {
  const out: Problems = {};
  const values = {
    trigger: draft.trigger,
    gate: draft.gate,
    ...(ctx.last ? { last: ctx.last } : {}),
  };
  const check = (text: string | undefined, was: string | undefined, key: FieldKey): void => {
    if (text === undefined || text === '') return;
    const broken = templateProblem(text);
    if (broken !== null) {
      out[key] = broken;
      return;
    }
    if (text === was) return;
    const unknown = unknownNames(text, values)[0];
    if (unknown) out[key] = unknown.message;
  };
  const { action } = draft;
  const was = draft.base?.action;
  if (action.type !== 'script') {
    check(action.prompt, was && was.type !== 'script' ? was.prompt : undefined, 'instructions');
  }
  if (draft.queueing?.mode === 'queue') {
    const wasQ = draft.base?.queueing;
    check(draft.queueing.key, wasQ?.mode === 'queue' ? wasQ.key : undefined, 'queueKey');
  }
  return out;
}

function extraProblems(
  draft: JobDraft,
  jobs: ReadonlyArray<TriggerOf>,
  ctx: ValidateContext,
): Problems {
  const out: Problems = {};
  const form: FormContext = {
    zone: ctx.zone ?? '',
    ...(ctx.now !== undefined ? { now: ctx.now } : {}),
  };
  const when = onceTimeProblem(draft, form);
  if (when) out.when = when;
  const every = everyProblem(draft);
  if (every) out.every = every;
  Object.assign(out, templateProblems(draft, ctx));
  const { start, stop } = draft.dates;
  if (start !== null && stop !== null && start > stop) out.dates = 'Start is after end';
  if (draft.queueing && draft.concurrency !== null) {
    out.queueing = 'Set the limit in the queue mode or as a concurrency limit, not both';
  } else if (draft.queueing?.mode === 'append' && draft.action.type !== 'continue') {
    out.queueing = 'Append needs a chat that is kept between runs';
  }
  const { trigger } = draft;
  if (trigger.type === 'webhook') {
    const a = draft.address;
    if (trigger.address === '' && !a) out.address = 'Name this address';
    if (a) {
      // A new address, or an existing one open for editing.
      if (a.name.trim() === '') out.address = 'Name this address';
      if (a.check.type !== 'none' && a.secret === undefined && a.handshake?.type !== 'saveSecret') {
        out.webhook = 'Add the secret';
      }
    }
  }
  if (scheduleUnreadable(draft)) out.schedule = 'Not a schedule I can read';
  if (trigger.type === 'follows') {
    const selfId = draft.base?.id;
    if (!jobs.some((j) => j.id === trigger.jobId)) out.follows = 'Job not found';
    else if (selfId !== undefined && followsLoop(selfId, trigger.jobId, jobs)) {
      out.follows = 'This would loop back to itself';
    }
  }
  return out;
}

export function validateDraft(
  draft: JobDraft,
  jobs: ReadonlyArray<TriggerOf>,
  ctx: ValidateContext = {},
): Problems {
  const problems: Problems = {};
  const built = toBody(draft);
  const parsed = (built.kind === 'create' ? JobCreateBody : JobPatchBody).safeParse(built.body);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      problems[fieldOf(issue, draft)] ??= messageOf(issue);
    }
  }
  // What this file wrote by hand says more than the schema's own words, so it wins.
  return { ...problems, ...extraProblems(draft, jobs, ctx) };
}
