// What Codex's app-server says and takes, in the host's terms: items as envelopes, errors as limits, a permission mode as an approval policy and sandbox.

import { TurnFailedError, type LimitFacts } from './providers/claude/limits.js';
import type { SdkEnvelope, SdkRunOptions } from './sdkBackend.js';
import type { RpcObject } from './codexClient.js';

export function codexPermission(mode: SdkRunOptions['permissionMode']): {
  approvalPolicy: string;
  sandbox: string;
} {
  if (mode === 'bypassPermissions')
    return { approvalPolicy: 'never', sandbox: 'danger-full-access' };
  if (mode === 'plan') return { approvalPolicy: 'on-request', sandbox: 'read-only' };
  if (mode === 'acceptEdits' || mode === 'default')
    return { approvalPolicy: 'on-request', sandbox: 'workspace-write' };
  throw new Error(
    'Codex does not support Claude auto permissions. Choose default, accept edits, plan, or bypass permissions.',
  );
}

const SANDBOX_POLICY: Record<string, string> = {
  'danger-full-access': 'dangerFullAccess',
  'read-only': 'readOnly',
  'workspace-write': 'workspaceWrite',
};

/** `codexPermission` as `turn/start` takes it: the sandbox is a policy object there, a name on a thread. */
export function codexTurnPermission(mode: SdkRunOptions['permissionMode']): {
  approvalPolicy: string;
  sandboxPolicy: { type: string };
} {
  const { approvalPolicy, sandbox } = codexPermission(mode);
  return { approvalPolicy, sandboxPolicy: { type: SANDBOX_POLICY[sandbox]! } };
}

/** The model's name to Codex: without the provider prefix the catalogue carries. */
export function codexModelName(model: string): string {
  return model.replace(/^openai\/(?:api\/)?/, '');
}

export function codexItem(item: RpcObject, complete: boolean): SdkEnvelope | undefined {
  const envelope = codexItemEnvelope(item, complete);
  return envelope && typeof item.id === 'string' ? { ...envelope, nativeId: item.id } : envelope;
}
/**
 * The model's reasoning on a completed Codex item, as the history log keeps it
 * (spec/04 § History). Undefined for any other item.
 */
export function codexThinking(item: RpcObject, complete: boolean): SdkEnvelope | undefined {
  if (!complete || item.type !== 'reasoning') return undefined;
  const parts = [...(item.summary ?? []), ...(item.content ?? [])].filter(
    (p: unknown): p is string => typeof p === 'string' && p.length > 0,
  );
  if (parts.length === 0) return undefined;
  return {
    type: 'system',
    thinking: parts.join('\n'),
    ...(typeof item.id === 'string' ? { nativeId: item.id } : {}),
  };
}

function codexItemEnvelope(item: RpcObject, complete: boolean): SdkEnvelope | undefined {
  if (item.type === 'agentMessage' && complete) return { type: 'assistant', content: item.text };
  const name =
    item.type === 'commandExecution'
      ? 'Bash'
      : item.type === 'fileChange'
        ? 'Edit'
        : item.type === 'mcpToolCall'
          ? `mcp__${item.server}__${item.tool}`
          : undefined;
  if (!name) return undefined;
  if (!complete)
    return {
      type: 'tool_use',
      tool: {
        name,
        callId: item.id,
        args:
          item.arguments ??
          (item.type === 'commandExecution'
            ? { command: item.command }
            : { changes: item.changes }),
      },
    };
  return {
    type: 'tool_result',
    toolResult: {
      name,
      callId: item.id,
      result: item.aggregatedOutput ?? item.result ?? item.error ?? item.changes ?? '',
      isError: item.status === 'failed' || Boolean(item.error),
    },
  };
}

/** App-server's own bookkeeping on an approval request, and the reason, which is the model's words. */
const NOT_THE_ACTION = new Set([
  'threadId',
  'turnId',
  'itemId',
  'approvalId',
  'startedAtMs',
  'environmentId',
  'availableDecisions',
  'commandActions',
  'proposedExecpolicyAmendment',
  'proposedNetworkPolicyAmendments',
  'reason',
]);

/** An approval request as the person is asked it. `changes`: what the request's item said it would change. */
export function codexApproval(
  method: string,
  params: RpcObject,
  changes: unknown,
): {
  tool: string;
  args: Record<string, unknown>;
  description?: string;
  agentWords?: true;
  fileChanges?: true;
} {
  const files = method.includes('fileChange');
  const given = Object.entries(params).filter(
    ([name, value]) =>
      !NOT_THE_ACTION.has(name) &&
      value !== null &&
      value !== undefined &&
      !(name === 'kind' && value === 'command'),
  );
  return {
    tool: files ? 'Edit' : 'Bash',
    args: {
      ...Object.fromEntries(given),
      ...(files ? { changes: changes ?? 'Codex did not say what it would change' } : {}),
    },
    ...(files && changes ? { fileChanges: true as const } : {}),
    ...(typeof params.reason === 'string' && params.reason !== ''
      ? { description: params.reason, agentWords: true as const }
      : typeof params.command === 'string'
        ? { description: params.command }
        : {}),
  };
}

/**
 * Codex's typed out-of-credit code, mapped into the shared limit facts. Codex
 * names it `usageLimitExceeded` on the app-server wire and `usage_limit_exceeded`
 * in the API error body; both mean this account has no credit left.
 */
export function codexLimitOf(error: unknown): LimitFacts | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const e = error as Record<string, unknown>;
  const code = e['codexErrorInfo'] ?? e['code'] ?? e['type'];
  return code === 'usageLimitExceeded' || code === 'usage_limit_exceeded'
    ? { kind: 'usage_limit_exceeded', status: 'rejected' }
    : undefined;
}

/** Codex's typed error kinds that are trouble on its side or the line to it, which passes. */
const CODEX_PASSING = new Set([
  'serveroverloaded',
  'internalservererror',
  'httpconnectionfailed',
  'responsestreamconnectionfailed',
  'responsestreamdisconnected',
  'responsetoomanyfailedattempts',
]);

/** Whether Codex's `codexErrorInfo` (a kind, or an object keyed by it) names trouble that passes. */
export function codexPassing(error: unknown): boolean {
  const info = (error as { codexErrorInfo?: unknown } | null | undefined)?.codexErrorInfo;
  const kind = typeof info === 'object' && info !== null ? Object.keys(info)[0] : info;
  return typeof kind === 'string' && CODEX_PASSING.has(kind.toLowerCase());
}

export class CodexTurnError extends TurnFailedError {
  constructor(
    message: string,
    readonly retrySafe: boolean,
    limit?: LimitFacts,
    passing = false,
  ) {
    super(message, limit, passing);
  }
}
