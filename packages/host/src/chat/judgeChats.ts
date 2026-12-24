import { randomUUID } from 'node:crypto';
import { isEndpointModel, type GoalView } from '@patch/wire';
import { judgeSystemPrompt } from '../goalPrompt.js';
import { verdictTool } from '../goalVerdictTool.js';
import type { AnswerTool } from '../sdkBackend.js';
import type { Verdict } from './goalVerdict.js';
import { prompts } from '../promptStore.js';
import type { ChatPart } from './context.js';
import { currentGoal } from './goalSet.js';
import { JUDGE_LIMITS, JUDGE_NATIVE_TOOLS, JUDGE_PATCH_TOOLS } from './judgeLimits.js';

export type JudgeChatsHost = ChatPart<
  'delegates' | 'lifecycle' | 'intake' | 'settings' | 'spawner',
  'goalModel'
>;

/**
 * A goal's judge chats (spec/04 § Goals): hidden, read-only chats whose own record is the judge's
 * memory. One per goal, made at its first check and kept until the goal leaves the set or the chat
 * goes; a check is one message to it.
 */
export class JudgeChats {
  constructor(
    private readonly host: JudgeChatsHost,
    private readonly verdict: (
      judgeChatId: string,
      verdict: Verdict,
    ) => { ok: boolean; text: string },
  ) {}

  /** The model that judges `chatId`: the setting, except that a chat on a model endpoint is judged on its own. */
  private modelFor(chatId: string): string {
    const own = this.host.chatState.require(chatId).model;
    const { goalModel } = this.host.opts;
    if (!goalModel) throw new Error('no goal judge model is configured on this host');
    return isEndpointModel(own) ? own! : goalModel();
  }

  /** The judge chat for `goal`, made if the goal has none (or its chat has been cleaned away) and on the model in force. */
  async ensure(chatId: string, goal: GoalView): Promise<string> {
    const { host } = this;
    const model = this.modelFor(chatId);
    const existing = goal.judgeChatId;
    if (existing !== null && host.metaStore.read(existing) !== undefined) {
      if (host.chatState.get(existing)?.model !== model)
        await host.settings.setModel(existing, model);
      return existing;
    }
    const parent = host.chatState.require(chatId);
    return host.spawner.spawn({
      folder: parent.folder,
      model,
      permissionMode: 'default',
      subagent: {
        parentChatId: chatId,
        label: `Judge · ${goal.title}`,
        judge: { goalId: goal.id },
      },
    });
  }

  /** The check: the agent's last message, as one machine message to the judge. */
  send(judgeChatId: string, statement: string, restricted?: true): Promise<void> {
    return this.host.intake.sendInput({
      ...(restricted ? { restricted } : {}),
      chatId: judgeChatId,
      message: prompts.render('goal.judge.statement', { statement }),
      localId: randomUUID(),
      origin: 'machine',
    });
  }

  /** Judge chats the goals no longer name are deleted with their record. */
  async discard(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      if (this.host.metaStore.read(id) !== undefined)
        await this.host.lifecycle.setDeleted(id, true);
    }
  }

  /** What a judge chat's turn is told, or undefined for any other chat. */
  promptFor(chatId: string): string | undefined {
    const judge = this.host.chatState.get(chatId)?.subagent?.judge;
    if (judge === undefined) return undefined;
    const parent = this.host.delegates.parentOf(chatId)!;
    const set = this.host.chatState.get(parent)?.goalSet;
    const goal = set === null || set === undefined ? undefined : currentGoal(set);
    return goal?.id === judge.goalId ? judgeSystemPrompt(goal, parent) : undefined;
  }

  /** What a judge chat's run is limited to, or nothing for any other chat. */
  runOptions(chatId: string): {
    tools?: string[];
    allowedTools?: string[];
    maxTurns?: number;
    confineReadsTo?: string;
    answerTool?: AnswerTool;
  } {
    if (this.host.chatState.get(chatId)?.subagent?.judge === undefined) return {};
    return {
      tools: JUDGE_NATIVE_TOOLS,
      allowedTools: JUDGE_PATCH_TOOLS,
      maxTurns: JUDGE_LIMITS.steps,
      confineReadsTo: this.host.chatState.require(chatId).folder,
      answerTool: verdictTool((v) => this.verdict(chatId, v)),
    };
  }
}
