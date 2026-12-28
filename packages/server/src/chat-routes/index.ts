// Chat REST endpoints: they mirror the WS surface events for HTTP clients (the CLI, a mobile pull-to-refresh)
// that keep no socket open. Listing, counting and searching chats is `chat-query-routes.ts`.
//
// NO FALLBACKS: folder missing → 400; unknown chat → 404; a host that does not answer → 504.

import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { ChatInputEvent, ChatStateEvent, ReportedBackend } from '@patch/wire';
import type { HeldRefusalDeps } from '../held-refusal.js';
import type { ChatMove } from '../chat-rehome.js';
import type { Registry } from '../registry.js';
import type { HostLink } from '../host-link.js';
import type { ModelCatalogues } from '../model-catalogues.js';
import type { Roster } from '../roster.js';
import type { ChatState } from '../chat-state.js';
import type { RefuseAway } from '../host-away-refusal.js';
import type { RecordStore } from '../record-store.js';
import type { ReachGate } from '../reach-gate.js';
import type { ComposerDraftStore } from '../composer-drafts.js';
import type { DraftAttachmentStore } from '../draft-attachments.js';
import { hostCalls } from './host-call.js';
import { registerSpawnRoutes } from './spawn.js';
import { registerDetailRoutes } from './detail.js';
import type { ArtifactLive } from '../artifact-live.js';
import { registerArtifactRoutes } from './artifacts.js';
import { registerRunningRoutes } from './running.js';
import { registerCatalogRoutes } from './catalog.js';
import { registerRelayRoutes } from './relays.js';
import { registerActionRoutes } from './actions.js';

export interface ChatRoutesDeps {
  logger: Logger;
  registry: Registry;
  hostLink: HostLink;
  modelCatalogues: Pick<ModelCatalogues, 'read'>;
  roster: Roster;
  chatState: ChatState;
  records: RecordStore;
  /** What an agent may reach: the same answer for a chat on any host. */
  gate: Pick<ReachGate, 'mayReach'>;
  /** Continue a failed chat: the one gate every surface's Continue goes through (`WsHub.forwardContinue`). */
  continueChat: (chatId: string, surfaceId: string) => Promise<boolean>;
  /** A deleted chat's composer draft and its still-draft attachments go with it. */
  composerDrafts: ComposerDraftStore;
  composerAttachments: DraftAttachmentStore;
  attachmentsDir: string;
  /** Drop the messages and requests the server holds for a chat that was deleted. */
  dropHeld: (chatId: string) => void;
  /** The messages the server holds for a chat, read without taking them. */
  heldMessages: (chatId: string) => readonly ChatInputEvent[];
  /** Where a refused first message goes so it is not lost, and what the spawn that was refused asked for. */
  heldRefusal: HeldRefusalDeps;
  /** Where artifacts (and their archived-state) live. */
  artifactsDir: string;
  /** The data of open pages, and what is done on them. */
  live: ArtifactLive;
  /** Moves a chat that keeps its id to another host: what sending a draft that continues one does. */
  rehome: (move: ChatMove) => Promise<void>;
  idGenerator: () => string;
  /** The account's `defaultModel`: the model a spawn that names none runs on. */
  defaultModel?: () => string | undefined;
  /** What a host last reported for one backend's accounts; lets a model-less spawn skip a provider with nothing able to run. */
  accountReport?: (hostId: string, backendId: string) => ReportedBackend | undefined;
  spawnErrorWaitMs?: number;
  refuseAway: RefuseAway;
  /** Override the wait for a host's answer to a change (tests). */
  hostAnswerWaitMs?: number;
  /** Sends a `chat.state` the server produced to every surface. */
  broadcastChatState?: (event: ChatStateEvent) => void;
}

export function registerChatRoutes(app: FastifyInstance, deps: ChatRoutesDeps): void {
  const calls = hostCalls(deps.hostLink, deps.idGenerator);
  registerSpawnRoutes(app, deps);
  registerDetailRoutes(app, deps);
  registerArtifactRoutes(app, deps);
  registerRunningRoutes(app, deps, calls);
  registerCatalogRoutes(app, deps, calls);
  registerRelayRoutes(app, deps);
  registerActionRoutes(app, deps);
}
