import type { GoalMark } from '@patch/wire';
import type { Ruling, RulingItem } from './chat/goalRuling.js';
import type { AnswerTool } from './sdkBackend.js';
import { cutAt } from './textClean.js';

/** The in-process tool server the judge's ruling is offered through. */
export const JUDGE_SERVER = 'goaljudge';

/** Hard cap on a returned note or reason — a safety bound only; the chat shows the whole text. */
const MAX_TEXT_LEN = 2000;

export type GoalVerdict = 'met' | 'not_met' | 'refused' | 'blocked' | 'waiting' | 'impossible';

/** What each verdict means. This is the judge's schema, so a settings edit cannot remove it. */
export const VERDICT_DEFINITIONS: Record<GoalVerdict, string> = {
  met: 'The goal is satisfied by what has actually happened, not by what the agent says it would do.',
  not_met:
    'Keep going. Give a short, actionable reason the agent should act on next. If it asked permission ' +
    'or offered options for work the goal already covers, say to go ahead and which way, without asking again.',
  refused:
    'The agent has said it will not do what the goal needs (it declines, objects, or sidesteps the ' +
    'work), as opposed to asking or being unable. Name what it declined.',
  blocked:
    'The agent cannot go any further without something only the user can give or do (a decision, a ' +
    'credential, access, a physical action), or has reached a point where a skill or standing rule ' +
    'says to stop and confirm with the user. Name exactly what it needs. Not the same as asking ' +
    'permission for work the goal already covers: that is not_met.',
  waiting:
    'The agent is waiting on someone or something outside the chat (a company, a service, a reply to an ' +
    'email), not on the user, and a background task, delegated agent or wake listed as running is ' +
    'watching for it. Name who it is waiting on.',
  impossible:
    'The goal cannot be satisfied by anyone; say why. Not the same as the agent being unwilling.',
};

const MARKS: readonly GoalMark[] = ['open', 'done', 'needs_you'];

/** The tool the judge answers through. */
export function verdictTool(opts: { checkIn?: boolean; mayAsk?: boolean } = {}): AnswerTool {
  const properties: Record<string, unknown> = {
    items: {
      type: 'array',
      description:
        "The current goal's checklist. Name an item by its id; on a prose goal with no checklist yet, list its items by text.",
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: "The item's id, as given." },
          text: { type: 'string', description: 'A new item, on a prose goal.' },
          mark: {
            type: 'string',
            enum: [...MARKS],
            description:
              `"done": ${VERDICT_DEFINITIONS.met}\n` +
              `"needs_you": ${VERDICT_DEFINITIONS.blocked}\n` +
              '"open": work remains that the agent can do.',
          },
          note: {
            type: 'string',
            description: 'One short sentence on why the item has this mark.',
          },
        },
        required: ['mark', 'note'],
        additionalProperties: false,
      },
    },
    reason: { type: 'string', description: VERDICT_DEFINITIONS.not_met },
    title: { type: 'string', description: 'A short title for a prose goal.' },
    needsYou: {
      type: 'array',
      items: { type: 'string' },
      description: 'What the user must do or supply, one line each, for items marked needs_you.',
    },
    impossible: { type: 'string', description: VERDICT_DEFINITIONS.impossible },
  };
  const required = ['items', 'reason'];
  if (opts.mayAsk) {
    properties['ask'] = {
      type: 'string',
      description:
        'A question for the agent when you cannot rule without its answer; the next ruling reads its reply.',
    };
  }
  if (opts.checkIn) {
    properties['onTrack'] = {
      type: 'string',
      enum: ['on_track', 'off_track'],
      description:
        '"on_track" when the work is making real progress towards the goal, "off_track" when it has drifted, is going in circles or is stuck.',
    };
    properties['onTrackReason'] = { type: 'string', description: 'Why it is on or off track.' };
    required.push('onTrack', 'onTrackReason');
  }
  return {
    server: JUDGE_SERVER,
    name: 'give_verdict',
    description:
      'Give your ruling on the goal. Call this exactly once, after you have checked, and only then.',
    inputSchema: { properties, required, additionalProperties: false },
  };
}

const text = (v: unknown): string | null => {
  if (typeof v !== 'string' || v.trim() === '') return null;
  const flat = v.trim().replace(/\s+/g, ' ');
  return flat.length > MAX_TEXT_LEN ? `${cutAt(flat, MAX_TEXT_LEN - 1).trimEnd()}…` : flat;
};

function parseItem(raw: unknown): RulingItem | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const mark = o['mark'];
  const note = text(o['note']);
  const id = text(o['id']);
  const label = text(o['text']);
  if (!MARKS.includes(mark as GoalMark) || note === null || (id === null && label === null)) {
    return null;
  }
  return {
    mark: mark as GoalMark,
    note,
    ...(id !== null ? { id } : {}),
    ...(label !== null ? { text: label } : {}),
  };
}

/** Coerce the arguments of a `give_verdict` call into a ruling, or null when nothing usable remains. */
export function parseRuling(args: unknown): Ruling | null {
  if (typeof args !== 'object' || args === null) return null;
  const o = args as Record<string, unknown>;
  const reason = text(o['reason']);
  if (reason === null || !Array.isArray(o['items']) || o['items'].length === 0) return null;
  const items = o['items'].map(parseItem);
  const needsYou = Array.isArray(o['needsYou']) ? o['needsYou'].map(text) : [];
  if (items.includes(null) || needsYou.includes(null)) return null;
  const onTrack = o['onTrack'];
  const onTrackReason = text(o['onTrackReason']);
  const checkedIn = onTrack !== undefined;
  if (
    checkedIn &&
    ((onTrack !== 'on_track' && onTrack !== 'off_track') || onTrackReason === null)
  ) {
    return null;
  }
  const title = text(o['title']);
  const impossible = text(o['impossible']);
  const ask = text(o['ask']);
  return {
    items: items as RulingItem[],
    reason,
    needsYou: needsYou as string[],
    ...(title !== null ? { title } : {}),
    ...(impossible !== null ? { impossible } : {}),
    ...(ask !== null ? { ask } : {}),
    ...(checkedIn
      ? { onTrack: onTrack as 'on_track' | 'off_track', onTrackReason: onTrackReason! }
      : {}),
  };
}
