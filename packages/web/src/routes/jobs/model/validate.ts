// Validation is the wire's own schema run on the body a save would send; this
// file only says which form field each schema issue belongs to, and adds the
// few rules the schema cannot express (they read other jobs, or two fields at
// once). Anything it cannot place lands on the form as a whole.

import { JobCreateBody, JobPatchBody, type Job } from '@patch/wire/jobs';
import type { JobDraft } from './draft.js';
import { scheduleUnreadable } from './schedule.js';
import { toBody } from './toBody.js';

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
  | 'window'
  | 'concurrency'
  | 'timeout'
  | 'queueing'
  | 'loop'
  | 'goals'
  | 'wakeHost'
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
  ['window', 'window'],
  ['concurrency', 'concurrency'],
  ['timeoutMinutes', 'timeout'],
  ['queueing', 'queueing'],
  ['wakeHost', 'wakeHost'],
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

function fieldOf(issue: Issue): FieldKey {
  const path = issue.path.join('.');
  const hit = FIELD_BY_PATH.find(([prefix]) => path === prefix || path.startsWith(`${prefix}.`));
  if (!hit) return 'form';
  return hit[1];
}

function messageOf(issue: Issue): string {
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

function extraProblems(draft: JobDraft, jobs: ReadonlyArray<TriggerOf>): Problems {
  const out: Problems = {};
  const { start, stop } = draft.dates;
  if (start !== null && stop !== null && start > stop) out.dates = 'Start is after end';
  if (draft.queueing && draft.concurrency !== null) {
    out.queueing = 'Set the limit in the queue mode or as a concurrency limit, not both';
  } else if (draft.queueing?.mode === 'append' && draft.action.type !== 'continue') {
    out.queueing = 'Append needs a chat that is kept between runs';
  }
  const { trigger } = draft;
  if (draft.wakeHost && trigger.type !== 'cron') {
    out.wakeHost = 'Wake host needs a cron schedule';
  }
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

export function validateDraft(draft: JobDraft, jobs: ReadonlyArray<TriggerOf>): Problems {
  const problems: Problems = {};
  const built = toBody(draft);
  const parsed = (built.kind === 'create' ? JobCreateBody : JobPatchBody).safeParse(built.body);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      problems[fieldOf(issue)] ??= messageOf(issue);
    }
  }
  return { ...extraProblems(draft, jobs), ...problems };
}
