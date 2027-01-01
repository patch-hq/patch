// An agent's own tool asking to run (the SDK's `canUseTool`): refused outright where the mode says so, else put
// to a person. Only the process that asked can run the tool, so the answer goes back to its call.

import { randomUUID } from 'node:crypto';
import { refusal } from '../chat/permissionPolicy.js';
import type { PermissionResult } from './kept.js';
import type { Announcing } from './announce.js';
import { levelKeyOf, type Family } from './access.js';
import type { PermissionsHost } from './requests.js';

export interface ToolAsk {
  /** `description` is the agent's own words. */
  agentWords?: true;
  /** `args.changes` is the change to files the agent's program reported. */
  fileChanges?: true;
  /** The agent process's own id for the call, which it asks with again after a restart. */
  callId?: string;
  /** What the provider says the tool is, where its names are the agent's own. */
  family?: Family;
}

export function askTool(
  open: Announcing,
  host: PermissionsHost,
  chatId: string,
  tool: string,
  args: Record<string, unknown>,
  description: string | undefined,
  branchId: string | undefined,
  decisionReason: string | undefined,
  { agentWords, fileChanges, callId, family }: ToolAsk = {},
): Promise<PermissionResult> {
  const again = open.reAsk(chatId, tool, callId, args, branchId);
  if (again) return again;
  const mode = host.permissionMode.running(chatId, branchId);
  const refused = refusal({
    tool,
    mode,
    subagent: host.chatState.get(chatId)?.subagent !== undefined,
    attended: host.turnOrigins.isAttended(chatId),
    ...(decisionReason !== undefined ? { decisionReason } : {}),
  });
  if (refused) {
    host.logger.warn({ chatId, tool, decisionReason }, refused.log);
    return Promise.resolve({ approve: false, denyMessage: refused.message, by: 'cancelled' });
  }
  // Let through what the person let this chat do, unless outside content is behind the turn.
  const grants = levelKeyOf(tool, chatId, host, family);
  if (
    grants !== undefined &&
    open.levels.has(chatId, grants) &&
    !host.permissionMode.restrictedNow(chatId)
  ) {
    return Promise.resolve({ approve: true, by: 'user' });
  }
  if (tool === 'Bash') {
    host.logger.warn(
      { chatId, tool, mode, decisionReason, description, command: args['command'] },
      'Bash escalated to a human permission ask',
    );
  }
  return open.raise(
    chatId,
    {
      requestId: randomUUID(),
      tool,
      args,
      // The SDK's own reason is the only explanation for a card nobody expected.
      description: description ?? decisionReason,
      ...(agentWords ? { agentWords } : {}),
      ...(fileChanges ? { fileChanges } : {}),
      ...(callId !== undefined ? { callId } : {}),
      ...(grants !== undefined ? { grants } : {}),
      ...(family ? { family } : {}),
    },
    branchId,
  );
}
