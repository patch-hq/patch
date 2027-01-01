import type { ChatMessageEvent, ChatSender, PanelSource } from '../events.js';
import type { Panel, SystemLineOf } from '../line.js';
import { firstLine } from './lineText.js';

/** A turn Patch starts itself, as the part of Patch that starts it says it. */
export type PatchStart =
  | { type: 'trigger'; source: 'wake' | 'watch' | 'todo' | 'finished_chats'; detail: string }
  | SystemLineOf<'agent_returned'>
  | SystemLineOf<'permission'>;

/** What started a turn: a job's source as the sender stamped it, a hook's block, a goal's follow-up, or another chat as the server stamped it. */
export interface TriggerFacts {
  from?: ChatSender | undefined;
  /** The Pad, view or MCP app whose text this is, as the server stamped it. */
  panel?: PanelSource | undefined;
  job?: { name?: string | undefined; event?: Record<string, unknown> | undefined } | undefined;
  hookTrigger?: ChatMessageEvent['hookTrigger'];
  goalTrigger?: ChatMessageEvent['goalTrigger'];
  started?: PatchStart | undefined;
}

const PANEL: Record<PanelSource['kind'], Panel> = {
  pad: 'pad',
  view: 'view',
  'mcp-app': 'mcp_app',
};

/** What a message records about the Pad, view or MCP app that wrote it. */
export const panelOf = (source: PanelSource): Panel => PANEL[source.kind];

/** The one place a turn's trigger becomes its line; every path that records a turn calls it. Undefined for a turn nothing typed started. */
export function triggerLineOf(
  t: TriggerFacts,
  body: string,
): SystemLineOf<'trigger' | 'agent_returned' | 'permission'> | undefined {
  if (t.started) {
    if (t.started.type === 'agent_returned' || t.started.type === 'permission') return t.started;
    return { ...t.started, detail: firstLine(t.started.detail), body };
  }
  if (t.hookTrigger) {
    return {
      type: 'trigger',
      source: 'hook',
      detail: t.hookTrigger.hooks.map((h) => h.hookName).join(', '),
      body,
    };
  }
  if (t.goalTrigger) {
    const { kind, reason } = t.goalTrigger;
    return {
      type: 'trigger',
      source: 'goal',
      detail: reason,
      ...(kind !== undefined ? { step: kind } : {}),
      body,
    };
  }
  if (t.job?.name !== undefined) {
    return {
      type: 'trigger',
      source: 'job',
      detail: t.job.name,
      ...(t.job.event !== undefined ? { event: t.job.event } : {}),
      body,
    };
  }
  if (t.panel) {
    // The line a surface from before `chat.message.panel` draws; `panel` beside it says which it was.
    const detail =
      t.panel.kind === 'mcp-app' ? `${t.panel.server} · ${t.panel.tool}` : t.panel.name;
    return {
      type: 'trigger',
      source: t.panel.kind === 'pad' ? 'pad' : 'automated',
      ...(detail !== undefined ? { detail } : {}),
      body,
    };
  }
  if (t.from) {
    // The line a surface from before `chat.message.from` draws; `from` beside it is who sent it.
    return {
      type: 'trigger',
      source: 'automated',
      ...(t.from.title !== null ? { detail: t.from.title } : {}),
      body,
    };
  }
  return undefined;
}
