// AI goal evaluator (spec/04 § Goals).
//
// When a chat with an open goal has stopped, a one-shot query rules on the goal's checklist and
// ANSWERS BY CALLING A TOOL, `give_verdict` (goalVerdictTool.ts). How much it may investigate
// follows the goal set's strictness: "trust" gives it no tools and no questions, "review" and "full"
// let it read the chat's history file and folder and put a question to the agent.
//
// One model judges every chat, whichever provider the chat itself runs on: the judge reads a
// record, so it has nothing to do with the chat's model, and it is chosen in Settings → Goals.
//
// NO FALLBACK: any failure — no credential, SDK error, timeout, no verdict given — resolves to
// null and the host reports it; the next stop tries again.

import { DEFAULT_GOAL_MODEL, PromptRenderError, isEndpointModel } from '@patch/wire';
import type { Logger } from 'pino';
import type { OAuthCheckResult } from './hostOptions.js';
import type { GoalEvalInput, GoalEvalResult } from './goalEvalTypes.js';
import type { JudgeAsked } from './context/capture.js';
import { buildPrompt } from './goalPrompt.js';
import { checkRuling, verdictTool } from './goalVerdictTool.js';
import type { PromptStore } from './promptStore.js';
import { sdkCredential } from './providers/claude/env.js';
import { type SdkBackend } from './sdkBackend.js';

/** Abort a hung evaluator call so it never leaks a warm SDK query. The judge reads files over several steps, so it gets minutes. */
const GOAL_EVAL_TIMEOUT_MS = 180_000;

export interface GoalJudgeSettings {
  /** The model that judges every chat, whichever provider the chat runs on. */
  model: string;
}

export interface MakeGoalEvaluatorOptions {
  /** Read per evaluation, so an edit in Settings applies to the next one. Absent means the defaults. */
  settings?: () => GoalJudgeSettings;
  /** Where the judge's prompts come from; the host's own store unless a test gives one. */
  prompts?: PromptStore;
  sdkBackend: SdkBackend;
  /** The host's own model-aware OAuth gate (mirrors chatRunner's `resolveOAuth`). */
  resolveOAuth: (model?: string) => OAuthCheckResult | Promise<OAuthCheckResult>;
  logger?: Logger;
}

/**
 * Build the host's `evaluateGoal` dependency from the SDK backend + OAuth gate. The returned function
 * wraps the whole one-shot in try/catch, aborts after `GOAL_EVAL_TIMEOUT_MS`, and always resolves to a
 * parsed ruling or null (never throws, never hangs).
 */
export function makeGoalEvaluator(
  opts: MakeGoalEvaluatorOptions,
): (input: GoalEvalInput, onAsked?: (asked: JudgeAsked) => void) => Promise<GoalEvalResult | null> {
  return async function evaluateGoal(
    input: GoalEvalInput,
    onAsked?: (asked: JudgeAsked) => void,
  ): Promise<GoalEvalResult | null> {
    const judge = opts.settings?.() ?? { model: DEFAULT_GOAL_MODEL };
    const model = isEndpointModel(input.chatModel) ? input.chatModel! : judge.model;
    const auth = await opts.resolveOAuth(model);
    if (!auth.ok) {
      opts.logger?.warn(
        { chatId: input.chatId, reason: auth.reason },
        'goal eval: no credential available',
      );
      return null;
    }
    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), GOAL_EVAL_TIMEOUT_MS);
    const tool = verdictTool(
      {
        mayAsk: input.mayAsk,
        ...(input.checkIn && !input.appeal ? { checkIn: true } : {}),
      },
      opts.prompts,
    );
    const toolName = `mcp__${tool.server}__${tool.name}`;
    try {
      let given: GoalEvalResult | null = null;
      let gaveOne = false;
      // What made the last call unusable; the tool tells the judge, which may call again.
      let problem: string | null = null;
      const prompt = buildPrompt(input, opts.prompts);
      // Reported as it is sent: the prompt, and the tools the judge has at this strictness.
      onAsked?.({
        model,
        strictness: input.strictness,
        prompt,
        tools: [...(input.strictness === 'trust' ? [] : ['Read', 'Grep', 'Glob']), tool.name],
      });
      for await (const env of opts.sdkBackend.run({
        prompt,
        inferenceProfile: input.strictness === 'trust' ? 'classifier' : 'investigator',
        answerTool: tool,
        cwd: input.folder,
        resumeSessionId: undefined,
        abortController,
        ...sdkCredential(auth),
        model,
        permissionMode: 'bypassPermissions',
      })) {
        if (env.type === 'tool_use' && env.tool?.name === toolName && given === null) {
          gaveOne = true;
          const parsed = checkRuling(env.tool?.args);
          if ('ok' in parsed) given = parsed.ok;
          else problem = parsed.problem;
        } else if (env.type === 'error') {
          throw new Error(env.errorMessage ?? 'goal eval: SDK error envelope');
        }
      }
      if (!gaveOne) {
        opts.logger?.warn({ chatId: input.chatId }, 'goal eval: the judge ended without a verdict');
      } else if (given === null) {
        opts.logger?.warn(
          { chatId: input.chatId, problem },
          'goal eval: the verdict call was not usable',
        );
      }
      return given;
    } catch (err) {
      // An edit that cannot be rendered is not "no answer": the goal runner puts its message on the chat.
      if (err instanceof PromptRenderError) throw err;
      if (abortController.signal.aborted) {
        opts.logger?.warn(
          { chatId: input.chatId },
          `goal eval: no answer within ${GOAL_EVAL_TIMEOUT_MS}ms`,
        );
        return null;
      }
      opts.logger?.warn({ chatId: input.chatId, err: (err as Error).message }, 'goal eval failed');
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}
