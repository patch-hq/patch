import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { requestCard, type CheckedDecision } from '@patch/wire';
import type { Subject } from '../check/subject.js';
import { personsApp } from '../caller/caller.js';
import { chatsMoved } from '../permissions/ended-chats.js';
import { HostCards } from '../permissions/host-cards.js';
import { Levels } from '../permissions/levels.js';
import type { CheckGate } from '../check/gate.js';
import { levelWidens } from '../check/widens.js';
import {
  answerSubject,
  sensitiveAnswers,
  type LevelEffects,
  type SensitiveAnswers,
} from '../permissions/answers.js';
import type { Level } from '@patch/wire/access';
import { Approvals } from '../permissions/approvals.js';
import { voiceAnswers, type VoiceAnswers } from '../permissions/voice-answers.js';
import { Permissions } from '../permissions/permit.js';
import { RestrictedTurns } from '../permissions/restricted-turns.js';
import { registerPermissionRoutes } from '../permissions/routes.js';
import { promptTextFrom } from '../prompt-text.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import type { CoreArea } from './core.js';

export interface PermissionsArea {
  permissions: Permissions;
  levels: Levels;
  /** What a person answered on a card, taken before it goes to the host. */
  answers: SensitiveAnswers;
  /** Whether a voice-only app may give this answer: the chat of a call it holds, a plain card or a question, and nothing wider. */
  voiceAnswers: VoiceAnswers;
  /** How a job is set to use the account's settings, and whether its runs always ask, once jobs are open. */
  bindJobs: (
    grant: (jobId: string) => void,
    alwaysAsks: (jobId: string | undefined, marked: boolean) => boolean,
  ) => void;
  /** What the device check signs when this waiting card is approved. */
  answerSubject: (
    requestId: string,
    decision: CheckedDecision,
    level: Level | undefined,
  ) => Subject | undefined;
}

/** The one answer to "may this chat's agent do this?", and what it is decided from. */
export function buildPermissionsArea(
  app: FastifyInstance,
  core: CoreArea,
  settings: SharedSettingsService,
  gate: CheckGate,
): PermissionsArea {
  const { registry, accountDir, chatState, hostLink } = core;
  const log = core.log.child({ component: 'permissions' });
  const levels = new Levels(join(accountDir, 'chat-levels.json'), log);
  const approvals = new Approvals(join(accountDir, 'approvals'), log);
  const restrictedTurns = new RestrictedTurns();
  const hostCards = new HostCards();
  hostLink.watchSent?.((event) => restrictedTurns.delivered(event));
  // Until it is back an answer for a card of a host that is away is still known, and waits for it; what the host no longer
  // holds when it is back is forgotten, and the cards it does hold are shown again.
  hostLink.onHostStatus((hostId, status) => status === 'online' && hostCards.forgetHost(hostId));
  hostLink.onEvent((event, hostId) => {
    if (event.type === 'chat.permission_request' && hostId !== null) {
      hostCards.shown(
        hostId,
        event.requestId,
        event.chatId,
        event.request.access?.request,
        requestCard(event.request) === 'question',
      );
    }
    if (event.type === 'chat.permission_response') hostCards.settled(event.requestId);
    if (event.type === 'chat.turn_ended') approvals.endLasting(event.chatId, { keepOpen: true });
  });
  let grantJob: ((jobId: string) => void) | undefined;
  let asks: ((jobId: string | undefined, marked: boolean) => boolean) | undefined;
  const effects: LevelEffects = {
    allAgents: (group) =>
      settings.update(
        { agentAccess: { ...settings.current().agentAccess, [group]: 'allow' } },
        { person: true },
      ),
    job: (jobId) => {
      if (!grantJob) throw new Error('a job was answered for before jobs were open');
      grantJob(jobId);
    },
  };
  const appOf = (surfaceId: string) => personsApp(registry, surfaceId);
  const permissions = new Permissions({
    setting: (group) => settings.current().agentAccess[group],
    alwaysAsks: (jobId, marked) => {
      if (!asks) throw new Error('a run was asked about before jobs were open');
      return asks(jobId, marked);
    },
    chats: chatState,
    protocolOf: (hostId) => hostLink.protocolOf(hostId),
    computerName: (hostId) => registry.hostName(hostId),
    accountName: settings.accountName,
    personsApp: appOf,
    levels,
    approvals,
    restrictedTurns,
    promptText: promptTextFrom(() => settings.current().promptOverrides),
  });
  const unwatch = chatState.onSectionsMoved((moved) =>
    chatsMoved(
      {
        approvals,
        hostCards,
        levels,
        restrictedTurns,
        toHost: (hostId, event) => void hostLink.sendTo(hostId, '_server', event),
        toApps: (event) => core.connections.sendToAll(event),
      },
      moved,
    ),
  );
  app.addHook('onClose', async () => unwatch());
  registerPermissionRoutes(app, {
    registry,
    permissions,
    levels,
    approvals,
    hostOf: async (chatId) => (await chatState.open(chatId))?.hostId,
    sendToHost: (hostId, event) => hostLink.sendTo(hostId, '_server', event),
  });
  return {
    permissions,
    levels,
    voiceAnswers: voiceAnswers({
      heldBy: (surfaceId) => core.connections.surfaceCalls.chatsHeldBy(surfaceId),
      approvals,
      hostCards,
    }),
    bindJobs: (grant, alwaysAsks) => {
      grantJob = grant;
      asks = alwaysAsks;
    },
    answers: sensitiveAnswers({
      approvals,
      levels,
      effects,
      personsApp: appOf,
      hostCards,
      gate,
      log,
    }),
    answerSubject: (requestId, decision, level) => {
      const open = approvals.waiting(requestId);
      if (open) return answerSubject(open, decision, level);
      return approvals.has(requestId) || !levelWidens(level)
        ? undefined
        : answerSubject({ id: requestId, digest: '', card: null }, decision, level);
    },
  };
}
