// What an answer means for the request it settles: the decision, what the agent is told, and the input a
// question's picks become.

import type { ChatPermissionRequestEvent, PermissionDecisionBy } from '@patch/wire';
import type { Level } from '@patch/wire/access';
import {
  PermissionEditInvalidError,
  updatedInputForPermissionEdit,
} from '../chat/permissionEdits.js';
import { defaultDenyMessage, type PermissionDecision } from '../chat/permissionPolicy.js';
import type { PermissionResult } from './kept.js';

export interface PermissionAnswer {
  requestId: string;
  /** Only used to address the echo for a request this host no longer holds. */
  chatId?: string;
  decision: PermissionDecision;
  editedNewString?: string;
  /** Off the wire: what the agent is told. */
  denyMessage?: string;
  /** Off the wire: the user's own words on a deny. */
  userReason?: string;
  /** Off the wire: who decided. Absent → the user. */
  by?: PermissionDecisionBy;
  /** It came from the person in an app, the only thing that approves a sensitive action. */
  fromApp?: true;
  /** The wider level the person chose with Allow. */
  level?: Level;
  /** Off the wire: why a withdrawn request ended. Absent when a message took its place. */
  cause?: 'stopped' | 'ended';
}

export interface Decided {
  decision: PermissionDecision;
  result: PermissionResult;
  updatedInput?: Record<string, unknown>;
  /** The payload could not be used, so the call is denied and this says why. */
  editError?: PermissionEditInvalidError;
}

/** A payload the tool cannot take denies the call and says why; it is never downgraded to a plain approval. */
export function decide({ request }: ChatPermissionRequestEvent, ans: PermissionAnswer): Decided {
  let updatedInput: Record<string, unknown> | undefined;
  let editError: PermissionEditInvalidError | undefined;
  if (ans.decision === 'approve_with_edits' && typeof ans.editedNewString === 'string') {
    const original =
      request.args && typeof request.args === 'object'
        ? (request.args as Record<string, unknown>)
        : {};
    try {
      updatedInput = updatedInputForPermissionEdit(request.tool, original, ans.editedNewString);
    } catch (err) {
      if (!(err instanceof PermissionEditInvalidError)) throw err;
      editError = err;
    }
  }
  const decision: PermissionDecision = editError ? 'deny' : ans.decision;
  const denyMessage =
    ans.denyMessage ?? defaultDenyMessage(request.tool, ans.decision, ans.userReason);
  return {
    decision,
    result: {
      approve: decision !== 'deny',
      by: ans.by ?? 'user',
      ...(decision === 'approve_with_session_allow' ? { sessionAllow: true } : {}),
      ...(updatedInput !== undefined ? { updatedInput } : {}),
      ...(denyMessage !== undefined ? { denyMessage } : {}),
    },
    ...(updatedInput !== undefined ? { updatedInput } : {}),
    ...(editError ? { editError } : {}),
  };
}
