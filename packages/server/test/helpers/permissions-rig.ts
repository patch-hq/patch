import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import {
  SENSITIVE_ACTIONS_PROTOCOL,
  type ChatSummary,
  type CheckProof,
  type OutsideContentMode,
  type SensitiveActionsMode,
} from '@patch/wire';
import type { SurfaceCaller } from '../../src/caller/caller.js';
import type { CheckGate } from '../../src/check/gate.js';
import { Allowances } from '../../src/permissions/allowances.js';
import { sensitiveAnswers } from '../../src/permissions/answers.js';
import { Approvals } from '../../src/permissions/approvals.js';
import { Permissions, type Permission } from '../../src/permissions/permit.js';
import { RestrictedTurns } from '../../src/permissions/restricted-turns.js';
import { defaultPromptText } from '../../src/prompt-text.js';

export const surfaceCaller = (over: Partial<SurfaceCaller> = {}): SurfaceCaller => ({
  kind: 'surface',
  accountId: 'acc',
  surfaceId: 'phone',
  surfaceKind: 'mobile',
  label: 'Phone',
  issuedAt: 1,
  scopes: ['account', 'mint'],
  expiresAt: null,
  ...over,
});

/** The permission check over real stores in a temporary folder: `chats` answers for a chat's row. */
export function permissionsRig(
  open: (chatId: string) => Promise<ChatSummary | undefined> | ChatSummary | undefined,
  mode: SensitiveActionsMode = 'ask',
  gate: Pick<CheckGate, 'required' | 'verify'> = {
    required: () => false,
    verify: async () => 'ok' as const,
  },
) {
  const dir = mkdtempSync(join(tmpdir(), 'patch-permissions-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const errors: unknown[] = [];
  const infos: unknown[] = [];
  const logger = {
    error: (...a: unknown[]) => void errors.push(a),
    info: (fields: unknown) => void infos.push(fields),
  } as never;
  const state = {
    mode,
    outsideContent: 'ask' as OutsideContentMode,
    protocol: SENSITIVE_ACTIONS_PROTOCOL,
    now: 1_000_000,
  };
  /** The apps signed in now, by surface id. */
  const apps = new Map<string, SurfaceCaller>([['phone', surfaceCaller()]]);
  const allowances = new Allowances(join(dir, 'always-allowed.json'), logger);
  const approvals = new Approvals(join(dir, 'approvals'), () => state.now, logger);
  const restrictedTurns = new RestrictedTurns();
  const personsApp = (surfaceId: string) => apps.get(surfaceId);
  const permissions = new Permissions({
    mode: () => state.mode,
    outsideContent: () => state.outsideContent,
    chats: { open: async (id: string) => await open(id) } as never,
    protocolOf: () => state.protocol,
    computerName: (hostId) => `Computer ${hostId}`,
    accountName: (accountId) => `Account ${accountId}`,
    personsApp,
    allowances,
    approvals,
    restrictedTurns,
    promptText: defaultPromptText,
  });
  const answers = sensitiveAnswers({ approvals, allowances, personsApp, gate, log: logger });
  return {
    dir,
    errors,
    infos,
    state,
    apps,
    permissions,
    allowances,
    approvals,
    restrictedTurns,
    answers,
    /** A person answers the card on `surfaceId`. */
    answer: (
      requestId: string,
      decision:
        | 'approve'
        | 'deny'
        | 'approve_with_session_allow'
        | 'approve_with_edits' = 'approve',
      from = { surfaceId: 'phone', protocol: SENSITIVE_ACTIONS_PROTOCOL },
      check?: CheckProof,
      viaNotification?: boolean,
    ) =>
      answers(
        {
          type: 'chat.permission_response',
          requestId,
          approve: decision !== 'deny',
          decision,
          ...(decision === 'approve_with_edits' ? { editedNewString: '' } : {}),
          ...(check ? { check } : {}),
        },
        from,
        viaNotification,
      ),
  };
}

/** The approval a request is waiting for; fails when it was answered any other way. */
export function cardFrom(permission: Permission) {
  if (permission.ok || permission.refusal.error !== 'approval_required') {
    throw new Error(`no card: ${JSON.stringify(permission)}`);
  }
  return permission.refusal;
}
