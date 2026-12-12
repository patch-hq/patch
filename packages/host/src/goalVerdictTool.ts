import type { GoalMark } from '@patch/wire';
import type { Ruling, RulingItem } from './chat/goalRuling.js';
import type { AnswerTool } from './sdkBackend.js';
import { prompts, type PromptStore } from './promptStore.js';
import { cutAt } from './textClean.js';

/** The in-process tool server the judge's ruling is offered through. */
export const JUDGE_SERVER = 'goaljudge';

/** Hard cap on a returned note or reason — a safety bound only; the chat shows the whole text. */
const MAX_TEXT_LEN = 2000;

export type GoalVerdict = 'met' | 'not_met' | 'blocked' | 'impossible';

/** What each verdict means, from the catalogue: this is the judge's schema text. */
export function verdictDefinitions(store: PromptStore = prompts): Record<GoalVerdict, string> {
  return {
    met: store.text('goal.verdict.met'),
    not_met: store.text('goal.verdict.not-met'),
    blocked: store.text('goal.verdict.blocked'),
    impossible: store.text('goal.verdict.impossible'),
  };
}

const MARKS: readonly GoalMark[] = ['open', 'done', 'needs_you'];

/** The tool the judge answers through. */
export function verdictTool(
  opts: { checkIn?: boolean; mayAsk?: boolean } = {},
  store: PromptStore = prompts,
): AnswerTool {
  const definitions = verdictDefinitions(store);
  const properties: Record<string, unknown> = {
    items: {
      type: 'array',
      description: store.text('goal.verdict.items'),
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: store.text('goal.verdict.item-id') },
          text: { type: 'string', description: store.text('goal.verdict.item-text') },
          mark: {
            type: 'string',
            enum: [...MARKS],
            description: store.render('goal.verdict.item-mark', {
              met: definitions.met,
              blocked: definitions.blocked,
            }),
          },
          note: { type: 'string', description: store.text('goal.verdict.item-note') },
        },
        required: ['mark', 'note'],
        additionalProperties: false,
      },
    },
    reason: { type: 'string', description: definitions.not_met },
    title: { type: 'string', description: store.text('goal.verdict.title') },
    needsYou: {
      type: 'array',
      items: { type: 'string' },
      description: store.text('goal.verdict.needs-you'),
    },
    impossible: { type: 'string', description: definitions.impossible },
  };
  const required = ['items', 'reason'];
  if (opts.mayAsk) {
    properties['ask'] = { type: 'string', description: store.text('goal.verdict.ask') };
  }
  if (opts.checkIn) {
    properties['onTrack'] = {
      type: 'string',
      enum: ['on_track', 'off_track'],
      description: store.text('goal.verdict.on-track'),
    };
    properties['onTrackReason'] = {
      type: 'string',
      description: store.text('goal.verdict.on-track-reason'),
    };
    required.push('onTrack', 'onTrackReason');
  }
  return {
    server: JUDGE_SERVER,
    name: 'give_verdict',
    description: store.text('goal.verdict.tool'),
    inputSchema: { properties, required, additionalProperties: false },
    // A call that cannot be read is refused with what was wrong, so the judge can call again
    // in the same run instead of the goal going unchecked.
    reply: (args) => {
      const parsed = checkRuling(args);
      return 'ok' in parsed
        ? { text: store.text('goal.verdict.ack'), isError: false }
        : {
            text: store.render('goal.verdict.refused', { problem: parsed.problem }),
            isError: true,
          };
    },
  };
}

const text = (v: unknown): string | null => {
  if (typeof v !== 'string' || v.trim() === '') return null;
  const flat = v.trim().replace(/\s+/g, ' ');
  return flat.length > MAX_TEXT_LEN ? `${cutAt(flat, MAX_TEXT_LEN - 1).trimEnd()}…` : flat;
};

type Parsed<T> = { ok: T } | { problem: string };

function parseItem(raw: unknown, at: number): Parsed<RulingItem> {
  if (typeof raw !== 'object' || raw === null) return { problem: `items[${at}] is not an object` };
  const o = raw as Record<string, unknown>;
  const mark = o['mark'];
  const note = text(o['note']);
  const id = text(o['id']);
  const label = text(o['text']);
  if (!MARKS.includes(mark as GoalMark)) {
    return { problem: `items[${at}].mark must be one of ${MARKS.join(', ')}` };
  }
  if (note === null) return { problem: `items[${at}].note is empty` };
  if (id === null && label === null) return { problem: `items[${at}] has neither id nor text` };
  return {
    ok: {
      mark: mark as GoalMark,
      note,
      ...(id !== null ? { id } : {}),
      ...(label !== null ? { text: label } : {}),
    },
  };
}

/** Coerce the arguments of a `give_verdict` call into a ruling, or say what makes it unusable. */
export function checkRuling(args: unknown): Parsed<Ruling> {
  if (typeof args !== 'object' || args === null)
    return { problem: 'the arguments are not an object' };
  const o = args as Record<string, unknown>;
  const reason = text(o['reason']);
  if (reason === null) return { problem: 'reason is empty' };
  if (!Array.isArray(o['items'])) return { problem: 'items is not an array' };
  if (o['items'].length === 0) return { problem: 'items is empty' };
  const items: RulingItem[] = [];
  for (const [at, raw] of o['items'].entries()) {
    const item = parseItem(raw, at);
    if ('problem' in item) return item;
    items.push(item.ok);
  }
  const rawNeeds: unknown[] = Array.isArray(o['needsYou']) ? o['needsYou'] : [];
  const needsYou: string[] = [];
  for (const [at, raw] of rawNeeds.entries()) {
    const need = text(raw);
    if (need === null) return { problem: `needsYou[${at}] is empty` };
    needsYou.push(need);
  }
  const onTrack = o['onTrack'];
  const onTrackReason = text(o['onTrackReason']);
  const checkedIn = onTrack !== undefined;
  if (checkedIn && onTrack !== 'on_track' && onTrack !== 'off_track') {
    return { problem: 'onTrack must be on_track or off_track' };
  }
  if (checkedIn && onTrackReason === null) return { problem: 'onTrackReason is empty' };
  const title = text(o['title']);
  const impossible = text(o['impossible']);
  const ask = text(o['ask']);
  return {
    ok: {
      items,
      reason,
      needsYou,
      ...(title !== null ? { title } : {}),
      ...(impossible !== null ? { impossible } : {}),
      ...(ask !== null ? { ask } : {}),
      ...(checkedIn
        ? { onTrack: onTrack as 'on_track' | 'off_track', onTrackReason: onTrackReason! }
        : {}),
    },
  };
}

/** Coerce the arguments of a `give_verdict` call into a ruling, or null when nothing usable remains. */
export function parseRuling(args: unknown): Ruling | null {
  const parsed = checkRuling(args);
  return 'ok' in parsed ? parsed.ok : null;
}
