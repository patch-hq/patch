import { DEFAULT_QUESTION_EXPIRED_PROMPT, type ChatPermissionResponseEvent } from '@patch/wire';
import type { SdkPermissionMode } from '../chatState.js';

/** The agent's built-in question tool (spec/02 § Questions are not approvals). */
export const ASK_USER_QUESTION = 'AskUserQuestion';

export type PermissionDecision = NonNullable<ChatPermissionResponseEvent['decision']>;

/**
 * How long an unanswered tool approval holds the turn open. Not part of the
 * question setting: an unattended job can be handed an approval card nobody
 * will see, and this is what frees it. Longer than a question's window because
 * someone who is there is likelier to approve a call than answer a question.
 */
export const APPROVAL_ANSWER_TIMEOUT_MS = 60 * 60 * 1000;

/** What the agent is told when a question expires: a function of the window, since the window is a host setting. */
export function questionExpiredMessage(
  seconds: number,
  template: string = DEFAULT_QUESTION_EXPIRED_PROMPT,
): string {
  return template.replaceAll('{seconds}', String(seconds));
}

/** Auto mode's classifier gave up on a Bash call and nobody is there to decide. */
export const AUTO_BASH_DENIED_MESSAGE =
  'Not run: auto mode could not approve this Bash command and nobody is available to decide. It was denied, not approved. Do not retry the same call blind. Carry on without it where the work does not depend on it, and say plainly in your report that it was skipped.';

/** The auto-mode denial with the classifier's own reason appended when the SDK gave one. */
export function autoBashDeniedMessage(reason?: string): string {
  const r = reason?.trim();
  return r ? `${AUTO_BASH_DENIED_MESSAGE}\n\nClassifier response: ${r}` : AUTO_BASH_DENIED_MESSAGE;
}

/** A `patch_agent` child that needs a decision is told to hand it up: its parent makes those, not the user. */
export const SUBAGENT_PERMISSION_DENIED_MESSAGE =
  'Not run: you are a subagent and nobody is available to approve or answer this. It was denied, not approved. Do not retry the same call blind. Carry on without it where the work does not depend on it, and say plainly in your final reply what you needed and why, so your parent can decide.';

/** An approval expired. Not a refusal. */
export const APPROVAL_EXPIRED_MESSAGE =
  'Not approved: the approval request timed out after 60 minutes without an answer. The user did not refuse — nobody saw it, and this chat may be unattended. Do not retry the same call blind. Carry on without it where the work does not depend on it, and say plainly in your report that it was skipped.';

/** The user sent a message instead of answering a question; that message is the answer. */
export const QUESTION_SUPERSEDED_MESSAGE =
  'No answer through this tool: the user replied with a message instead of picking an option. That message is the next user turn in this conversation — read it and take it as the answer. Do not assume any of the options you offered, and do not ask the same question again.';

/** The user stopped the turn while a request was outstanding. Not a refusal of the call. */
export const PERMISSION_STOPPED_MESSAGE =
  'Not approved: the user stopped this turn while the request was still outstanding. They did not refuse the call itself — the turn is over. Stop work here; do not retry it or start anything else.';

/** Cancel on a question card: declining to answer, not refusing the plan. Without it the SDK's generic denial reads as a refusal. */
export const QUESTION_CANCELLED_MESSAGE =
  'No answer: the user cancelled this question without picking an option. This is not a refusal of your plan — they are declining to answer, not telling you to stop. Continue the turn and use your own judgement on anything you can decide yourself. Only stop and come back to them if what is next is genuinely something only they can resolve: an ambiguity you cannot settle any other way, or a step that is destructive, irreversible, spends money, or otherwise affects the real world.';

export interface PermissionCall {
  tool: string;
  subagent: boolean;
  mode: SdkPermissionMode;
  /** Someone is at the other end who can answer. */
  attended: boolean;
  decisionReason?: string;
}

/**
 * A call that is refused outright instead of put to a person: a subagent's
 * (nobody can open its chat), and a Bash call auto mode's classifier would not
 * approve on a turn nobody is attending. Other tools still ask.
 */
export function refusal(call: PermissionCall): { message: string; log: string } | null {
  if (call.subagent) {
    return {
      message: SUBAGENT_PERMISSION_DENIED_MESSAGE,
      log: 'subagent permission request denied, not raised',
    };
  }
  if (call.tool === 'Bash' && call.mode === 'auto' && !call.attended) {
    return {
      message: autoBashDeniedMessage(call.decisionReason),
      log: 'auto mode escalated Bash; denied without asking',
    };
  }
  return null;
}

export interface QuestionExpirySetting {
  enabled: boolean;
  seconds: number;
  expiredPrompt: string;
}

export interface AnswerWindow {
  timeoutMs: number;
  denyMessage: string;
}

/** How long a request gets and what the agent is told when it runs out; null for a question on a host with expiry off. */
export function answerWindow(tool: string, setting: QuestionExpirySetting): AnswerWindow | null {
  if (tool !== ASK_USER_QUESTION) {
    return { timeoutMs: APPROVAL_ANSWER_TIMEOUT_MS, denyMessage: APPROVAL_EXPIRED_MESSAGE };
  }
  if (!setting.enabled) return null;
  return {
    timeoutMs: setting.seconds * 1000,
    denyMessage: questionExpiredMessage(setting.seconds, setting.expiredPrompt),
  };
}

/** What the agent is told about a deny that came with no message of its own. */
export function defaultDenyMessage(
  tool: string,
  decision: PermissionDecision,
  userReason: string | undefined,
): string | undefined {
  if (decision !== 'deny') return undefined;
  if (userReason !== undefined) return `The user denied this and said: ${userReason}`;
  return tool === ASK_USER_QUESTION ? QUESTION_CANCELLED_MESSAGE : undefined;
}
