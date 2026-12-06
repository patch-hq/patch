import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { spokenTime } from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';
import type { ChatLog } from '../chatLog.js';
import type { ChatStateMap } from '../chatState.js';
import {
  clip,
  renderAgentStatement,
  renderGoalTranscript,
  renderToolActivity,
  renderUserScope,
  textOf,
  type GoalEvalInput,
  type ToolActivityEntry,
} from '../goalEval.js';
import type { MetaStore } from '../meta.js';
import { readTrack } from '../readTrack.js';
import type { WakeScheduler } from '../wake.js';
import type { WatchScheduler } from '../watch.js';
import type { ChatEventsPort } from './events.js';

/** What the judge is told about a chat, whichever question it is asked. */
export type JudgeBase = Omit<GoalEvalInput, 'chatId' | 'checkIn' | 'reviewImpossible' | 'appeal'>;

export interface GoalJudgeInputHost {
  readonly chatState: ChatStateMap;
  readonly chatLog: ChatLog;
  readonly metaStore: MetaStore;
  readonly events: ChatEventsPort;
  readonly logger: Logger;
  readonly watch: Pick<WatchScheduler, 'list'>;
  readonly wake: Pick<WakeScheduler, 'peek'>;
}

const RECENT_TOOLS = 15;

/** Assembles the one input every goal judgement is built on, and keeps the recent tool activity it shows. */
export class GoalJudgeInput {
  private readonly toolArgs = new Map<string, unknown>();
  private readonly toolActivity = new Map<string, ToolActivityEntry[]>();

  constructor(private readonly host: GoalJudgeInputHost) {}

  noteToolCall(chatId: string, callId: string, args: unknown): void {
    this.toolArgs.set(`${chatId}:${callId}`, clip(textOf(args), 160));
  }

  noteToolResult(
    chatId: string,
    r: { name: string; callId: string; result: unknown; isError?: boolean },
  ): void {
    const key = `${chatId}:${r.callId}`;
    const args = this.toolArgs.get(key);
    this.toolArgs.delete(key);
    const list = this.toolActivity.get(chatId) ?? [];
    list.push({
      name: r.name,
      args: args ?? '',
      result: clip(textOf(r.result), 400),
      isError: r.isError === true,
    });
    if (list.length > RECENT_TOOLS) list.splice(0, list.length - RECENT_TOOLS);
    this.toolActivity.set(chatId, list);
  }

  /** `turnsEvaluated` counts this judgement. */
  build(chatId: string, condition: string): JudgeBase {
    const state = this.host.chatState.get(chatId)!;
    return {
      condition,
      transcript: renderGoalTranscript(state.lastMessages),
      turnsEvaluated: (state.goalProgress?.turnsEvaluated ?? 0) + 1,
      folder: state.folder,
      ...(state.model ? { chatModel: state.model } : {}),
      background: this.describeBackground(chatId),
      recentTools: renderToolActivity(this.toolActivity.get(chatId) ?? []),
      historyFile: this.writeHistory(chatId),
      userScope: renderUserScope(state.lastMessages),
      agentStatement: renderAgentStatement(state.lastMessages),
    };
  }

  /**
   * What the host knows about the chat's background work, so the judge can reject a claim
   * that the agent is "waiting on" a monitor that has in fact finished or died.
   */
  private describeBackground(chatId: string): string {
    const recs = this.host.watch.list(chatId);
    const lines: string[] = [];
    for (const r of recs.filter((r) => r.status === 'running')) {
      lines.push(`- RUNNING watch: ${r.description}`);
    }
    for (const d of this.host.chatState.list()) {
      if (d.subagent?.parentChatId === chatId && d.subagent.outcome === undefined) {
        lines.push(`- RUNNING delegated agent: ${d.subagent.label ?? d.chatId}`);
      }
    }
    const wake = this.host.wake.peek(chatId);
    if (wake !== null) {
      lines.push(
        `- PENDING ${wake.every !== undefined ? 'recurring wake (loop)' : 'wake'} due ${spokenTime(wake.fireAt, Date.now(), accountTimeZone())}: ${wake.message.slice(0, 120)}`,
      );
    }
    const ended = recs
      .filter((r) => r.status !== 'running')
      .slice(0, 5)
      .map(
        (r) =>
          `- ended watch: ${r.description}: ${r.status} (exit ${r.exitCode ?? 'unknown'}${r.signal ? `, signal ${r.signal}` : ''})`,
      );
    if (lines.length === 0 && ended.length === 0) {
      return 'No background tasks or monitors are running or have run.';
    }
    const head =
      lines.length > 0
        ? `Running or pending now:\n${lines.join('\n')}`
        : 'Nothing is running or pending now.';
    return ended.length > 0 ? `${head}\nRecently ended:\n${ended.join('\n')}` : head;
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
