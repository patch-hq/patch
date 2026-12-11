import type { GoalMark, GoalStrictness, GoalView } from '@patch/wire';
import type { Ruling } from './chat/goalRuling.js';

export interface GoalAppeal {
  itemId: string;
  /** The mark the agent says the item deserves. */
  mark: GoalMark;
  argument: string;
  evidence: ReadonlyArray<{
    kind: 'skill_step' | 'user_message' | 'file' | 'tool_result';
    /** Where to look: the skill and step, the message, the file path, the tool call. */
    where: string;
    quote?: string | undefined;
  }>;
  /** The ruling being disputed, as the item stands. */
  previous: string;
}

/** What the judge is told. The goals carry their marks, so the judge starts from its last ruling. */
export interface GoalEvalInput {
  chatId: string;
  folder: string;
  strictness: GoalStrictness;
  goals: GoalView[];
  current: number;
  /** Host-verified state of this chat's background work (never the agent's own claim). */
  background: string;
  /** The agent's latest message, verbatim: where it states what is done and what blocks it. */
  agentStatement: string;
  /** A text file holding the chat's whole record for the judge to read. */
  historyFile?: string;
  /** The chat's own model. A chat on a model endpoint is judged on that model. */
  chatModel?: string;
  /** This judgement is also a check-in: the ruling must say whether the goal is on track. */
  checkIn?: boolean;
  /** The judge asked the agent this, and the latest message is the answer. */
  ask?: string;
  /** The judge may put a question to the agent instead of ruling. */
  mayAsk: boolean;
  appeal?: GoalAppeal;
}

export type GoalEvalResult = Ruling;
