import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { CheckedDecision } from '@patch/wire';
import type { Subject } from '../check/subject.js';
import { personsApp } from '../caller/caller.js';
import { Allowances } from '../permissions/allowances.js';
import type { CheckGate } from '../check/gate.js';
import { answerSubject, sensitiveAnswers, type SensitiveAnswers } from '../permissions/answers.js';
import { Approvals } from '../permissions/approvals.js';
import { Permissions } from '../permissions/permit.js';
import { RestrictedTurns } from '../permissions/restricted-turns.js';
import { registerPermissionRoutes } from '../permissions/routes.js';
import { promptTextFrom } from '../prompt-text.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import type { CoreArea } from './core.js';

export interface PermissionsArea {
  permissions: Permissions;
  allowances: Allowances;
  /** What a person answered on a card, taken before it goes to the host. */
  answers: SensitiveAnswers;
  /** What the device check signs when this waiting card is approved. */
  answerSubject: (requestId: string, decision: CheckedDecision) => Subject | undefined;
}

/** The one answer to "may this chat's agent do this?", and what it is decided from. */
export function buildPermissionsArea(
  app: FastifyInstance,
  core: CoreArea,
  settings: SharedSettingsService,
  gate: CheckGate,
): PermissionsArea {
  const { registry, accountDir, chatState, hostLink, now } = core;
  const log = core.log.child({ component: 'permissions' });
  const allowances = new Allowances(join(accountDir, 'always-allowed.json'), log);
  const approvals = new Approvals(join(accountDir, 'approvals'), now, log);
  const restrictedTurns = new RestrictedTurns();
  hostLink.watchSent?.((event) => restrictedTurns.delivered(event));
  // A card answered after the turn that asked is for the turn the answer starts.
  hostLink.onEvent((event) => {
    if (event.type === 'chat.turn_ended') approvals.endLasting(event.chatId, { keepOpen: true });
  });
  const appOf = (surfaceId: string) => personsApp(registry, surfaceId);
  const permissions = new Permissions({
    mode: () => settings.current().sensitiveActions,
    outsideContent: () => settings.current().outsideContent,
    chats: chatState,
    protocolOf: (hostId) => hostLink.protocolOf(hostId),
    computerName: (hostId) => registry.hostName(hostId),
    accountName: settings.accountName,
    personsApp: appOf,
    allowances,
    approvals,
    restrictedTurns,
    promptText: promptTextFrom(() => settings.current().promptOverrides),
  });
  const unwatch = chatState.onSectionsMoved((moved) => {
    for (const { chatId, status } of moved) {
      if (status !== 'active') approvals.endLasting(chatId, { keepOpen: false });
      if (status !== 'deleted') continue;
      allowances.forget(chatId);
      restrictedTurns.forget(chatId);
    }
  });
  app.addHook('onClose', async () => unwatch());
  registerPermissionRoutes(app, { registry, chats: chatState, permissions, allowances, approvals });
  return {
    permissions,
    allowances,
    answers: sensitiveAnswers({ approvals, allowances, personsApp: appOf, gate, log }),
    answerSubject: (requestId, decision) => {
      const open = approvals.waiting(requestId);
      return open && answerSubject(open, decision);
    },
  };
}
