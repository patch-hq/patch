import { panelOf, triggerLineOf, userTurnLine, type TriggerFacts } from '@patch/wire/rows';
import type { ChatMessageEvent, JobSource, TurnOrigin } from '@patch/wire';

/** What a turn says about who started it, from the request that began it or the ledger entry that carried it. */
export interface TurnTrigger extends TriggerFacts {
  origin?: TurnOrigin | undefined;
  jobTrigger?: boolean | undefined;
  job?: JobSource | undefined;
}

/** The fields a user message carries when Patch started its turn, including its typed line: written the same whether the turn began idle or was taken in mid-turn. */
export function triggerRecord(
  t: TurnTrigger,
  content: string,
): Pick<
  ChatMessageEvent,
  'origin' | 'jobTrigger' | 'hookTrigger' | 'goalTrigger' | 'line' | 'from' | 'panel'
> {
  const line = triggerLineOf(t, content) ?? userTurnLine({ content, ...t });
  return {
    ...(t.jobTrigger ? { jobTrigger: true as const } : {}),
    ...(t.hookTrigger ? { hookTrigger: t.hookTrigger } : {}),
    ...(t.goalTrigger ? { goalTrigger: t.goalTrigger } : {}),
    ...(t.origin === 'machine' ? { origin: t.origin } : {}),
    ...(line ? { line } : {}),
    ...(t.from ? { from: t.from } : {}),
    ...(t.panel ? { panel: panelOf(t.panel) } : {}),
  };
}
