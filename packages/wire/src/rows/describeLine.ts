// The words, icon and tone of a transcript line (spec/03 § System lines).
//
// One pure function, so a line reads the same on every surface. A surface maps
// `icon` to its own icon set and passes in how it writes instants and failures.

import type { PermissionMode } from '../permission-mode.js';
import type { SystemLine, SystemLineOf } from '../line.js';
import type { GoalTriggerKind, GoalVerdict } from '../goals.js';
import { compactionFigures } from './summary.js';

/** The icon vocabulary; each surface draws these from its own set. */
export type LineIcon =
  | 'compact'
  | 'shield'
  | 'swap'
  | 'link'
  | 'unplug'
  | 'target'
  | 'zap'
  | 'clock'
  | 'eye'
  | 'list'
  | 'check'
  | 'x'
  | 'pad'
  | 'flag'
  | 'bot'
  | 'terminal'
  | 'return'
  | 'phone'
  | 'note'
  | 'info';

/** Colours the icon and label only: `warn` needs a look, `bad` went wrong, `ok` went well. */
export type LineTone = 'neutral' | 'ok' | 'warn' | 'bad';

/** What opens under a line: preformatted text, markdown, or label/value figures. */
export type LineBody =
  | { format: 'text' | 'markdown'; text: string }
  | { format: 'figures'; rows: [string, string][] };

/** How a surface writes what depends on the reader: their zone, their words for modes. */
export interface LineFormat {
  clock(ms: number): string;
  reset(ms: number): string;
  approval(mode: PermissionMode): string;
}

export interface LineView {
  icon: LineIcon;
  label: string;
  detail?: string;
  tone: LineTone;
  body?: LineBody;
}

/** A call's reply is a card, not a line. */
export type DescribableLine = Exclude<SystemLine, { type: 'call_reply' }>;

const MAX_DETAIL = 80;

const clip = (text: string): string => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > MAX_DETAIL ? `${t.slice(0, MAX_DETAIL - 1).trimEnd()}…` : t;
};

const kilo = (n: number): string => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

const withDetail = (view: Omit<LineView, 'detail'>, detail: string | undefined): LineView => {
  const d = detail === undefined ? '' : clip(detail);
  return d === '' ? view : { ...view, detail: d };
};

const withBody = (view: LineView, text: string, format: 'text' | 'markdown' = 'text'): LineView =>
  text.trim() === '' ? view : { ...view, body: { format, text } };

const TRIGGERS: Record<
  SystemLineOf<'trigger'>['source'],
  { icon: LineIcon; label: string; tone?: LineTone }
> = {
  job: { icon: 'clock', label: 'Job fired' },
  wake: { icon: 'clock', label: 'Scheduled wake' },
  watch: { icon: 'eye', label: 'Watch update' },
  todo: { icon: 'list', label: 'Next todo' },
  hook: { icon: 'zap', label: 'Blocked by hook' },
  goal: { icon: 'target', label: 'Goal not met', tone: 'warn' },
  user_done: { icon: 'check', label: 'Marked done' },
  user_rejected: { icon: 'x', label: 'Rejected' },
  pad: { icon: 'pad', label: 'Pad' },
  finished_chats: { icon: 'flag', label: 'Chats finished' },
  automated: { icon: 'bot', label: 'Automated message' },
};

const APPEAL: Record<SystemLineOf<'goal_appeal'>['result'], { label: string; tone: LineTone }> = {
  appealed: { label: 'Goal ruling appealed', tone: 'neutral' },
  accepted: { label: 'Appeal accepted', tone: 'ok' },
  rejected: { label: 'Appeal rejected', tone: 'bad' },
};

const GOAL_STEP: Record<GoalTriggerKind, { label: string; tone: LineTone }> = {
  started: { label: 'Goal started', tone: 'neutral' },
  continue: { label: 'Goal not met', tone: 'warn' },
  question: { label: 'Goal question', tone: 'neutral' },
};

const CHECK_VERDICT: Record<GoalVerdict, { label: string; tone: LineTone }> = {
  not_complete: { label: 'Not complete', tone: 'warn' },
  waiting: { label: 'Waiting', tone: 'neutral' },
  failed: { label: 'Check failed', tone: 'bad' },
};

const CHECK_FAILED = 'The judge stopped before deciding. It runs again at the next stop.';

/** "Goal 2 of 3"; a line written before goals were counted keeps its old words. */
const goalOf = (line: SystemLineOf<'goal'>, old: string, now: string): string =>
  line.goals === undefined ? old : `Goal ${line.index + 1} of ${line.goals}${now}`;

function describeGoal(line: SystemLineOf<'goal'>): LineView {
  const title = line.title;
  switch (line.kind) {
    case 'started':
      return withBody(
        withDetail(
          { icon: 'target', label: goalOf(line, 'Goal started', ''), tone: 'neutral' },
          title,
        ),
        line.told ?? '',
      );
    case 'checked': {
      if (line.verdict !== undefined) {
        const { label, tone } = CHECK_VERDICT[line.verdict];
        const text = line.message ?? (line.verdict === 'failed' ? CHECK_FAILED : '');
        return withBody({ icon: 'target', label, tone }, text);
      }
      const view = withDetail(
        { icon: 'target', label: 'Goal checked', tone: 'neutral' },
        line.total > 0 ? `${line.done} of ${line.total} done` : undefined,
      );
      return line.ask
        ? {
            ...view,
            body: {
              format: 'figures',
              rows: [
                ['Asked', line.ask.question],
                ['Answer', line.ask.answer ?? 'not yet'],
              ],
            },
          }
        : view;
    }
    case 'met':
      return withBody(
        withDetail(
          {
            icon: 'target',
            label: line.last ? 'All goals complete' : goalOf(line, 'Goal met', ' complete'),
            tone: 'ok',
          },
          title,
        ),
        line.items?.join('\n') ?? line.reason ?? '',
      );
    case 'impossible':
      return withBody(
        withDetail({ icon: 'target', label: 'Goal impossible', tone: 'bad' }, title),
        line.reason ?? '',
      );
    default:
      return unrecognised(`goal line (${String((line as { kind?: unknown }).kind)})`);
  }
}

/** What started a turn the chat did not get from a person: the same words wherever it is drawn or told to the agent. */
export function describeTrigger(line: SystemLineOf<'trigger'>): LineView {
  const t = line.source === 'goal' && line.step ? GOAL_STEP[line.step] : TRIGGERS[line.source];
  if (t === undefined) return unrecognised(`trigger (${line.step ?? line.source})`);
  return withBody(
    withDetail(
      {
        icon: 'icon' in t ? t.icon : 'target',
        label: t.label,
        tone: t.tone ?? 'neutral',
      },
      line.detail,
    ),
    line.body,
  );
}

/** A stored line of a type this build does not know draws as a plain note rather than breaking the chat. */
function unknownLine(line: never): LineView {
  const { type } = line as { type: string };
  return { icon: 'note', label: type, tone: 'neutral' };
}
/**
 * A line this build cannot describe: a record from a newer host, or a value an old record never
 * had. Drawn as a row that says so, because a surface that reads `.icon` off nothing crashes the
 * whole transcript.
 */
const unrecognised = (what: string): LineView => ({
  icon: 'info',
  label: `Unrecognised ${what}`,
  tone: 'warn',
});

export function describeLine(line: DescribableLine, fmt: LineFormat): LineView {
  switch (line.type) {
    case 'compaction':
      return {
        icon: 'compact',
        label: 'Conversation compacted',
        detail:
          line.postTokens === undefined
            ? `${kilo(line.preTokens)} tokens before`
            : `${kilo(line.preTokens)} → ${kilo(line.postTokens)} tokens`,
        tone: 'neutral',
        body: { format: 'figures', rows: compactionFigures(line) },
      };
    case 'approval_mode':
      return withDetail(
        {
          icon: 'shield',
          label: `Approval mode set to ${fmt.approval(line.mode)}`,
          tone: 'neutral',
        },
        line.automatic ? 'by Claude Code' : undefined,
      );
    case 'provider_switch':
      return {
        icon: 'swap',
        label: `Switched to ${line.model}`,
        detail: `${line.seededMessages} messages carried`,
        tone: 'neutral',
      };
    case 'linked_chat':
      return { icon: 'link', label: 'Continued in a linked chat', tone: 'neutral' };
    case 'session_gone':
      return { icon: 'link', label: 'Session expired on the provider', tone: 'neutral' };
    case 'host_offline':
      return {
        icon: 'unplug',
        label: `${line.hostName} was offline`,
        detail: `${fmt.clock(line.from)}–${fmt.clock(line.to)}`,
        tone: 'neutral',
      };
    case 'account_switch':
      return {
        icon: 'swap',
        label: `Switched from ${line.from} to ${line.to}`,
        detail:
          line.until === undefined
            ? `${line.from} is out of credit`
            : `${line.from} is out until ${fmt.reset(line.until)}`,
        tone: 'neutral',
      };
    case 'trigger':
      return describeTrigger(line);
    case 'permission':
      return withBody(
        withDetail(
          {
            icon: 'shield',
            label: 'Permission',
            tone: line.outcome === 'denied' ? 'warn' : 'neutral',
          },
          line.title,
        ),
        line.body,
      );
    case 'goal':
      return describeGoal(line);
    case 'goal_appeal':
      if (APPEAL[line.result] === undefined) return unrecognised(`goal appeal (${line.result})`);
      return withBody({ icon: 'target', ...APPEAL[line.result] }, line.reason);
    case 'background_task':
      return {
        icon: line.task === 'agent' ? 'bot' : 'terminal',
        label: line.description,
        detail: [
          line.task,
          line.status,
          ...(line.exitCode === null ? [] : [`exit ${line.exitCode}`]),
        ].join(' · '),
        tone: line.status === 'failed' ? 'bad' : 'neutral',
      };
    case 'agent_returned':
      return withBody(
        { icon: 'return', label: 'Agent returned', detail: clip(line.title), tone: 'neutral' },
        line.reply,
        'markdown',
      );
    case 'call':
      return { icon: 'phone', label: line.text, tone: 'neutral' };
    case 'note':
      return withBody({ icon: 'note', label: line.label, tone: 'neutral' }, line.text);
    case 'notice':
      return { icon: 'info', label: line.text, tone: 'neutral' };
    case 'webhook_subscription':
      return {
        icon: 'eye',
        label: `Allow this chat to subscribe to ${line.target}?`,
        detail: clip(line.name),
        tone: 'warn',
      };
    default:
      return unknownLine(line);
  }
}
