// Human-readable renderers for a job's trigger and action on the Jobs tab
// (spec/15 § Jobs screen), trigger labels come from @patch/wire's `describeTrigger`.
//
// Deliberately loosely-typed (structural, not the strict `@patch/wire/jobs`
// union) — the Jobs tab has always parsed job JSON tolerantly (see
// `normalise()` in `app/(tabs)/jobs.tsx`) rather than rejecting a shape a
// server or an older/newer host sends, and these renderers are called on
// exactly that loosely-parsed data.
//
// One thing NOT ported from web's jobDescribe.ts: the date-range annotation
// on a trigger label (`describeDateRange`, spec/08 § Filter's `now` bounds).
// That reads the filter with `react-querybuilder`'s JSONata parser, a
// web-only dependency — pulling it into the mobile bundle for one label
// suffix isn't worth the weight. A job with a date-bounded filter still shows
// its ordinary trigger label here; the range itself is only visible from the
// web Jobs page.

import { ensureChatId } from '@patch/wire/jobs';
import { describeTrigger } from '@patch/wire';
import type { JobTrigger } from '@patch/wire/jobs';

export interface DescribableTrigger {
  type?: string;
  expression?: string;
  timezone?: string;
  rrule?: string;
  address?: string;
  filter?: string;
  on?: string;
}

/**
 * Natural-language label for any trigger shape the Jobs tab might see: the same
 * `describeTrigger` the web list uses, for the shapes it can phrase. A trigger
 * missing the field its type needs, or of a kind this build doesn't know, reads
 * as its raw type (or the literal `'trigger'`).
 */
export function triggerLabel(
  trigger: DescribableTrigger | undefined,
  viewerTimeZone?: string,
  /** The webhook's sender, from its address. */
  sender?: string,
): string {
  switch (trigger?.type) {
    case 'cron':
      return trigger.expression
        ? describeTrigger(
            { type: 'cron', expression: trigger.expression, timezone: trigger.timezone },
            viewerTimeZone,
          )
        : 'cron';
    case 'recurrence':
      return trigger.rrule
        ? describeTrigger(
            { type: 'recurrence', rrule: trigger.rrule, timezone: trigger.timezone ?? 'UTC' },
            viewerTimeZone,
          )
        : 'recurrence';
    case 'webhook':
      return describeTrigger({ type: 'webhook' } as JobTrigger, viewerTimeZone, sender);
    case 'follows':
      return describeTrigger({ type: 'follows', on: trigger.on } as JobTrigger);
    default:
      return trigger?.type ?? 'trigger';
  }
}

export interface DescribableAction {
  type?: string;
  skill?: string;
  prompt?: string;
  folder?: string;
  chatId?: string;
  command?: string;
}

/** The action's two-axis verb, e.g. "spawn · skill" or "message · prompt". */
export function actionVerb(action: DescribableAction): string {
  // A `script` action has neither skill nor prompt — it runs a command, so the
  // second axis is the command itself, named here as `command`.
  if (action.type === 'script') return 'script · command';
  const what = action.skill ? 'skill' : 'prompt';
  return `${action.type ?? 'action'} · ${what}`;
}

/** Cut to 48 on code points: a code-unit slice can split an emoji's surrogate pair. */
function clip48(text: string): string {
  const chars = Array.from(text);
  return chars.length > 48 ? `${chars.slice(0, 47).join('')}…` : text;
}

/**
 * The action's target: skill name, quoted prompt, folder, or chat id.
 * `hostName` is resolved by the caller against live presence state (the
 * mobile Jobs tab's own `hostNames` map, mirroring `JobsRoute.tsx`'s).
 */
export function actionTarget(action: DescribableAction, hostName?: string): string {
  if (action.type === 'script') {
    const lines = (action.command ?? '').split('\n');
    const first = lines.find((l) => {
      const t = l.trim();
      return t.length > 0 && !t.startsWith('#');
    });
    const head = (first ?? lines[0] ?? '').trim();
    const clipped = clip48(head);
    return lines.length > 1 ? `"${clipped}" · ${lines.length} lines` : `"${clipped}"`;
  }
  const folderAddressed = action.type === 'spawn' || action.type === 'continue';
  if (action.skill) {
    if (!folderAddressed) return action.skill;
    const folder = hostName ? `${hostName} · ${action.folder ?? ''}` : (action.folder ?? '');
    return `${action.skill} · ${folder}`;
  }
  if (action.prompt) {
    const p = action.prompt.trim();
    const clipped = clip48(p);
    const quoted = `"${clipped}"`;
    if (!folderAddressed) return quoted;
    const folder = hostName ? `${hostName} · ${action.folder ?? ''}` : (action.folder ?? '');
    return `${quoted} · ${folder}`;
  }
  if (action.type === 'message') return action.chatId ?? '';
  return hostName ? `${hostName} · ${action.folder ?? ''}` : (action.folder ?? '');
}

/**
 * The chat a job links to (spec/14 § Jobs view). An unkeyed `ensure` owns one
 * stable chat; `message` targets a fixed chat; `spawn` makes a fresh chat
 * each fire, so it falls back to the most-recent run's chatId. null →
 * nothing to link yet (a spawn never fired).
 */
export function jobChatId(
  job: { id: string; actionType?: string; ensureKey?: string; messageChatId?: string },
  latestRunChatId: string | undefined,
): string | null {
  if (job.actionType === 'continue' && job.ensureKey === undefined) return ensureChatId(job.id);
  if (job.actionType === 'message') return job.messageChatId ?? null;
  return latestRunChatId ?? null;
}

/** "N queued" — nothing when there's no backlog (spec/08 § Concurrency). */
export function queuedLabel(queued: number | undefined): string | null {
  return queued && queued > 0 ? `${queued} queued` : null;
}
