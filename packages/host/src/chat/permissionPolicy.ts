import { PROMPT_CATALOGUE, type ChatPermissionResponseEvent } from '@patch/wire';
import { prompts, type PromptStore } from '../promptStore.js';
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
export function questionExpiredMessage(seconds: number, store: PromptStore = prompts): string {
  return store.render('agent.question-expired', { seconds: String(seconds) });
}

// The default wording of each refusal; what is sent is read through the prompt store at the time.
const defaultOf = (id: string): string => PROMPT_CATALOGUE.get(id).default;

/** Auto mode's classifier gave up on a Bash call and nobody is there to decide. */
export const AUTO_BASH_DENIED_MESSAGE = defaultOf('denial.auto-bash');

/** The auto-mode denial with the classifier's own reason appended when the SDK gave one. */
export function autoBashDeniedMessage(reason?: string, store: PromptStore = prompts): string {
  const r = reason?.trim();
  const base = store.text('denial.auto-bash');
  return r ? base + store.render('denial.auto-bash.reason', { reason: r }) : base;
}

/** A `patch_agent` child that needs a decision is told to hand it up: its parent makes those, not the user. */
export const SUBAGENT_PERMISSION_DENIED_MESSAGE = defaultOf('denial.subagent');

/** An approval expired. Not a refusal. */
export const APPROVAL_EXPIRED_MESSAGE = defaultOf('denial.approval-expired');

/** The user sent a message instead of answering a question; that message is the answer. */
export const QUESTION_SUPERSEDED_MESSAGE = defaultOf('denial.question-superseded');

/** The user stopped the turn while a request was outstanding. Not a refusal of the call. */
export const PERMISSION_STOPPED_MESSAGE = defaultOf('denial.permission-stopped');

/** Cancel on a question card: declining to answer, not refusing the plan. Without it the SDK's generic denial reads as a refusal. */
export const QUESTION_CANCELLED_MESSAGE = defaultOf('denial.question-cancelled');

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
 * (nobody can open its chat), a Bash call auto mode's classifier would not
 * approve on a turn nobody is attending, and a Bash call Claude Code stops even
 * in bypass, where the person chose never to be asked. Other tools still ask.
 */
export function refusal(call: PermissionCall): { message: string; log: string } | null {
  if (call.subagent) {
    return {
      message: prompts.text('denial.subagent'),
      log: 'subagent permission request denied, not raised',
    };
  }
  if (call.tool === 'Bash' && call.mode === 'auto' && !call.attended) {
    return {
      message: autoBashDeniedMessage(call.decisionReason),
      log: 'auto mode escalated Bash; denied without asking',
    };
  }
  if (call.tool === 'Bash' && call.mode === 'bypassPermissions') {
    return {
      message: prompts.render('denial.bypass-bash', {
        reason: call.decisionReason?.trim() || 'It gave no reason',
      }),
      log: 'Claude Code stopped Bash in bypass; denied without asking',
    };
  }
  return null;
}

export interface QuestionExpirySetting {
  enabled: boolean;
  seconds: number;
}

export interface AnswerWindow {
  timeoutMs: number;
  denyMessage: string;
}

/** How long a request gets and what the agent is told when it runs out; null for a question on a host with expiry off. */
export function answerWindow(tool: string, setting: QuestionExpirySetting): AnswerWindow | null {
  if (tool !== ASK_USER_QUESTION) {
    return {
      timeoutMs: APPROVAL_ANSWER_TIMEOUT_MS,
      denyMessage: prompts.text('denial.approval-expired'),
    };
  }
  if (!setting.enabled) return null;
  return {
    timeoutMs: setting.seconds * 1000,
    denyMessage: questionExpiredMessage(setting.seconds),
  };
}

/** What the agent is told about a deny that came with no message of its own. */
export function defaultDenyMessage(
  tool: string,
  decision: PermissionDecision,
  userReason: string | undefined,
): string | undefined {
  if (decision !== 'deny') return undefined;
  if (userReason !== undefined) return prompts.render('denial.user-reason', { reason: userReason });
  return tool === ASK_USER_QUESTION ? prompts.text('denial.question-cancelled') : undefined;
}
