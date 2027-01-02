import { alwaysAsksFor } from '../../src/jobs/outside-access.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, vi } from 'vitest';
import {
  AGENT_ACCESS_PROTOCOL,
  type ChatSummary,
  type CheckProof,
  type OutsideContentMode,
} from '@patch/wire';
import {
  agentAccessFromSensitiveActions,
  type AgentAccess,
  type Level,
  type SettingGroup,
} from '@patch/wire/access';
import type { SurfaceCaller } from '../../src/caller/caller.js';
import type { CheckGate } from '../../src/check/gate.js';
import { Levels } from '../../src/permissions/levels.js';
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

/** The permission check over real stores in a temporary folder: `chats` answers for a chat's row. `patch`: what Control Patch is set to. */
export function permissionsRig(
  open: (chatId: string) => Promise<ChatSummary | undefined> | ChatSummary | undefined,
  patch: 'off' | 'ask' | 'always' = 'ask',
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
    access: agentAccessFromSensitiveActions(patch) as AgentAccess,
    outsideContent: 'ask' as OutsideContentMode,
    /** The jobs a person set to Use my settings. */
    granted: new Set<string>(),
    protocol: AGENT_ACCESS_PROTOCOL as number,
    now: 1_000_000,
  };
  const effects = {
    allAgents: vi.fn<(group: SettingGroup) => void>(),
    job: vi.fn<(id: string) => void>(),
  };
  /** The apps signed in now, by surface id. */
  const apps = new Map<string, SurfaceCaller>([['phone', surfaceCaller()]]);
  const levels = new Levels(join(dir, 'chat-levels.json'), logger);
  const approvals = new Approvals(join(dir, 'approvals'), logger);
  const restrictedTurns = new RestrictedTurns();
  const personsApp = (surfaceId: string) => apps.get(surfaceId);
  const permissions = new Permissions({
    setting: (group) => state.access[group],
    alwaysAsks: alwaysAsksFor(
      () => state.outsideContent,
      { get: (id) => (state.granted.has(id) ? { outsideAccess: 'granted' } : undefined) },
      { get: () => undefined },
    ),
    chats: { open: async (id: string) => await open(id) } as never,
    protocolOf: () => state.protocol,
    computerName: (hostId) => `Computer ${hostId}`,
    accountName: (accountId) => `Account ${accountId}`,
    personsApp,
    levels,
    approvals,
    restrictedTurns,
    promptText: defaultPromptText,
  });
  const answers = sensitiveAnswers({
    approvals,
    levels,
    effects,
    personsApp,
    hostCards: { requestOf: () => undefined, knows: () => false },
    gate,
    log: logger,
  });
  return {
    dir,
    errors,
    infos,
    state,
    apps,
    permissions,
    levels,
    effects,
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
      from = { surfaceId: 'phone' },
      check?: CheckProof,
      viaNotification?: boolean,
      level?: Level,
    ) =>
      answers(
        {
          type: 'chat.permission_response',
          requestId,
          approve: decision !== 'deny',
          decision,
          ...(decision === 'approve_with_edits' ? { editedNewString: '' } : {}),
          ...(check ? { check } : {}),
          ...(level ? { level } : {}),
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
