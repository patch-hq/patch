import { randomUUID } from 'node:crypto';
import { isEndpointModel, type GoalView } from '@patch/wire';
import { judgeSystemPrompt } from '../goalPrompt.js';
import { verdictTool } from '../goalVerdictTool.js';
import type { AnswerTool } from '../sdkBackend.js';
import type { Verdict } from './goalVerdict.js';
import { prompts } from '../promptStore.js';
import type { ChatPart } from './context.js';
import { stepsUnderReview, type StoredGoalSet } from './goalSet.js';
import { JUDGE_LIMITS, JUDGE_NATIVE_TOOLS, JUDGE_PATCH_TOOLS } from './judgeLimits.js';

export type JudgeChatsHost = ChatPart<
  'delegates' | 'lifecycle' | 'intake' | 'settings' | 'spawner',
  'goalModel'
>;

/**
 * A goal's judge chat (spec/04 § Goals): a hidden, read-only chat whose own record is the judge's
 * memory. Made at the goal's first review and kept while any step it reviewed is on the goal; a
 * review is one message to it.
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

  /** The goal's judge chat, made if it has none (or its chat has been cleaned away) and on the model in force. */
  async ensure(chatId: string, set: StoredGoalSet): Promise<string> {
    const { host } = this;
    const model = this.modelFor(chatId);
    const existing = set.goals.flatMap((g) => g.judgeChatId ?? []).at(-1) ?? null;
    if (existing !== null && host.metaStore.read(existing) !== undefined) {
      if (host.chatState.get(existing)?.model !== model)
        await host.settings.setModel(existing, model);
      return existing;
    }
    const parent = host.chatState.require(chatId);
    const [step] = stepsUnderReview(set);
    return host.spawner.spawn({
      folder: parent.folder,
      model,
      permissionMode: 'default',
      subagent: {
        parentChatId: chatId,
        label: `Judge · ${step!.title}`,
        judge: { goalId: step!.id },
      },
    });
  }

  /** The check: the agent's last message, as one machine message to the judge. */
  send(judgeChatId: string, statement: string, restricted?: true): Promise<void> {
    return this.host.intake.sendInput({
      restricted: restricted === true,
      chatId: judgeChatId,
      message: prompts.render('goal.judge.statement', { statement }),
      localId: randomUUID(),
      origin: 'machine',
    });
  }

  /** Deletes, with their record, the judge chats `before` named and `after` no longer does. */
  async discard(before: readonly GoalView[], after: readonly GoalView[] = []): Promise<void> {
    const kept = new Set(after.map((g) => g.judgeChatId));
    for (const id of new Set(before.map((g) => g.judgeChatId))) {
      if (id !== null && !kept.has(id) && this.host.metaStore.read(id) !== undefined)
        await this.host.lifecycle.setDeleted(id, true);
    }
  }

  /** What a judge chat's turn is told, or undefined for any other chat. */
  promptFor(chatId: string): string | undefined {
    if (!this.host.delegates.isJudge(chatId)) return undefined;
    const set = this.host.chatState.get(this.host.delegates.parentOf(chatId)!)?.goalSet;
    const steps = set ? stepsUnderReview(set).filter((g) => g.judgeChatId === chatId) : [];
    return steps.length === 0 ? undefined : judgeSystemPrompt(steps);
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
