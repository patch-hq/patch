import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spokenTime } from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';
import type { GoalAppeal, GoalEvalInput } from '../goalEvalTypes.js';
import { clip, renderAgentStatement, textOf } from '../goalRender.js';
import { readTrack } from '../readTrack.js';
import type { ChatPart } from './context.js';
import { MAX_ASKS_PER_GOAL, type StoredGoalSet } from './goalSet.js';

export type GoalJudgeInputHost = ChatPart<'chatLog' | 'delegates' | 'watch' | 'wake'>;

/** Assembles the input every goal judgement is built on. */
export class GoalJudgeInput {
  constructor(private readonly host: GoalJudgeInputHost) {}

  build(
    chatId: string,
    set: StoredGoalSet,
    extra: { checkIn?: boolean; appeal?: GoalAppeal } = {},
  ): GoalEvalInput {
    const state = this.host.chatState.get(chatId)!;
    const { strictness } = set;
    const historyFile = strictness === 'trust' ? undefined : this.writeHistory(chatId);
    return {
      chatId,
      folder: state.folder,
      strictness,
      goals: set.goals,
      current: set.current,
      background: this.describeBackground(chatId),
      agentStatement: renderAgentStatement(state.lastMessages),
      mayAsk: strictness !== 'trust' && set.asks < MAX_ASKS_PER_GOAL && !extra.appeal,
      ...(state.model ? { chatModel: state.model } : {}),
      ...(historyFile !== undefined ? { historyFile } : {}),
      ...(set.ask !== null ? { ask: set.ask } : {}),
      ...(extra.checkIn ? { checkIn: true } : {}),
      ...(extra.appeal ? { appeal: extra.appeal } : {}),
    };
  }

  /**
   * What the host knows about the chat's background work, so the judge can reject a claim
   * that the agent is "waiting on" a monitor that has in fact finished or died.
   */
  private describeBackground(chatId: string): string {
    const recs = this.host.watch.list(chatId);
    const wake = this.host.wake.peek(chatId);
    return backgroundText({
      running: [
        ...recs.filter((r) => r.status === 'running').map((r) => `RUNNING watch: ${r.description}`),
        ...this.host.delegates.running(chatId).map((d) => `RUNNING delegated agent: ${d.label}`),
        ...(wake !== null
          ? [
              `PENDING ${wake.every !== undefined ? 'recurring wake (loop)' : 'wake'} due ${spokenTime(wake.fireAt, Date.now(), accountTimeZone())}: ${wake.message.slice(0, 120)}`,
            ]
          : []),
      ],
      ended: recs
        .filter((r) => r.status !== 'running')
        .slice(0, 5)
        .map(
          (r) =>
            `ended watch: ${r.description}: ${r.status} (exit ${r.exitCode ?? 'unknown'}${r.signal ? `, signal ${r.signal}` : ''})`,
        ),
    });
  }

  /** The chat's whole record as one text file for the judge to read, rewritten before each judgement. */
  private writeHistory(chatId: string): string | undefined {
    const meta = this.host.metaStore.read(chatId);
    if (!meta) return undefined;
    try {
      const branchId = meta.activeBranchId ?? this.host.events.branchIdFor(chatId);
      const lines: string[] = [];
      for (const { event } of readTrack(this.host.chatLog, chatId, meta, branchId, -1)) {
        const e = event as unknown as Record<string, unknown>;
        const seq = String(e['seq'] ?? '');
        if (e['type'] === 'chat.message') {
          lines.push(`[${seq}] ${String(e['role'])}: ${String(e['content'] ?? '')}`);
        } else if (e['type'] === 'chat.tool_call') {
          lines.push(`[${seq}] TOOL CALL ${String(e['tool'])}: ${clip(textOf(e['args']), 3000)}`);
        } else if (e['type'] === 'chat.tool_result') {
          lines.push(
            `[${seq}] TOOL RESULT ${String(e['tool'])}${e['isError'] === true ? ' (error)' : ''}: ${clip(textOf(e['result']), 12000)}`,
          );
        }
      }
      const dir = join(tmpdir(), 'patch-goal-judge');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${chatId.replace(/[^A-Za-z0-9_-]/g, '_')}.txt`);
      writeFileSync(file, lines.join('\n\n'), 'utf8');
      return file;
    } catch (err) {
      this.host.logger.warn({ chatId, err }, 'goal judge: could not write the history file');
      return undefined;
    }
  }
}

/** The host-verified list of background work the judge is shown: what is running or pending, what ended. */
export function backgroundText(work: {
  running: readonly string[];
  ended: readonly string[];
}): string {
  if (work.running.length === 0 && work.ended.length === 0) {
    return 'No background tasks or monitors are running or have run.';
  }
  const head =
    work.running.length > 0
      ? `Running or pending now:\n${work.running.map((l) => `- ${l}`).join('\n')}`
      : 'Nothing is running or pending now.';
  return work.ended.length > 0
    ? `${head}\nRecently ended:\n${work.ended.map((l) => `- ${l}`).join('\n')}`
    : head;
}
