import type { GoalMark } from '@patch/wire';
import type { Verdict } from './chat/goalVerdict.js';
import type { AnswerTool } from './sdkBackend.js';
import { prompts, type PromptStore } from './promptStore.js';

/** The in-process tool server the judge's verdict is offered through. */
export const JUDGE_SERVER = 'goaljudge';

const OUTCOMES: readonly Verdict['outcome'][] = [
  'complete',
  'not_complete',
  'waiting',
  'needs_you',
];
const MARKS: readonly GoalMark[] = ['open', 'done'];

type Parsed = { ok: Verdict } | { problem: string };

/** The arguments of a `give_verdict` call as a verdict, or what is wrong with them. */
export function parseVerdict(args: unknown): Parsed {
  if (typeof args !== 'object' || args === null)
    return { problem: 'the arguments are not an object' };
  const o = args as Record<string, unknown>;
  if (!OUTCOMES.includes(o['outcome'] as Verdict['outcome'])) {
    return { problem: `outcome must be one of ${OUTCOMES.join(', ')}` };
  }
  const items: Array<{ id: string; mark: GoalMark; note: string }> = [];
  for (const [at, raw] of (Array.isArray(o['items']) ? o['items'] : []).entries()) {
    const i = (raw ?? {}) as Record<string, unknown>;
    if (typeof i['id'] !== 'string' || i['id'] === '') return { problem: `items[${at}] has no id` };
    if (!MARKS.includes(i['mark'] as GoalMark))
      return { problem: `items[${at}].mark must be open or done` };
    if (typeof i['note'] !== 'string') return { problem: `items[${at}] has no note` };
    items.push({ id: i['id'], mark: i['mark'] as GoalMark, note: i['note'] });
  }
  const asks = o['asks'] ?? [];
  if (!Array.isArray(asks) || asks.some((a) => typeof a !== 'string' || a.trim() === '')) {
    return { problem: 'asks must be a list of non-empty lines' };
  }
  return {
    ok: {
      outcome: o['outcome'] as Verdict['outcome'],
      ...(typeof o['message'] === 'string' ? { message: o['message'] } : {}),
      items,
      ...(asks.length > 0 ? { asks: (asks as string[]).map((a) => a.trim()) } : {}),
    },
  };
}

/** The tool the judge answers through; a call that cannot be applied is refused with what was wrong, so the judge can call again in the same run. */
export function verdictTool(
  apply: (verdict: Verdict) => { ok: boolean; text: string },
  store: PromptStore = prompts,
): AnswerTool {
  return {
    server: JUDGE_SERVER,
    name: 'give_verdict',
    description: store.text('goal.verdict.tool'),
    inputSchema: {
      properties: {
        outcome: {
          type: 'string',
          enum: [...OUTCOMES],
          description: [
            `complete: ${store.text('goal.verdict.met')}`,
            `not_complete: ${store.text('goal.verdict.not-met')}`,
            `waiting: ${store.text('goal.verdict.waiting')}`,
            `needs_you: ${store.text('goal.verdict.needs-you')}`,
          ].join('\n'),
        },
        message: {
          type: 'string',
          description:
            'What the agent still lacks (not_complete), or what the check waits for (waiting). Omit for complete.',
        },
        asks: {
          type: 'array',
          description: store.text('goal.verdict.asks'),
          items: { type: 'string' },
        },
        items: {
          type: 'array',
          description: store.text('goal.verdict.items'),
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: store.text('goal.verdict.item-id') },
              mark: {
                type: 'string',
                enum: [...MARKS],
                description: store.render('goal.verdict.item-mark', {
                  met: store.text('goal.verdict.met'),
                  blocked: '',
                }),
              },
              note: { type: 'string', description: store.text('goal.verdict.item-note') },
            },
            required: ['id', 'mark', 'note'],
            additionalProperties: false,
          },
        },
      },
      required: ['outcome'],
      additionalProperties: false,
    },
    reply: (args) => {
      const parsed = parseVerdict(args);
      if ('problem' in parsed) {
        return {
          text: store.render('goal.verdict.refused', { problem: parsed.problem }),
          isError: true,
        };
      }
      const reply = apply(parsed.ok);
      return { text: reply.text, isError: !reply.ok };
    },
  };
}
