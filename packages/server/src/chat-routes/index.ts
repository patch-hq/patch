// Chat REST endpoints: they mirror the WS surface events for HTTP clients (the CLI, a mobile pull-to-refresh)
// that keep no socket open. Listing, counting and searching chats is `chat-query-routes.ts`.
//
// NO FALLBACKS: folder missing → 400; unknown chat → 404; a host that does not answer → 504.

import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { ChatStateEvent } from '@patch/wire';
import type { ChatStarter } from '../chat-starter.js';
import type { ChatMove } from '../chat-rehome.js';
import type { Registry } from '../registry.js';
import type { ServerQueue } from '../server-queue.js';
import type { HostLink } from '../host-link.js';
import type { ModelCatalogues } from '../model-catalogues.js';
import type { Roster } from '../roster.js';
import type { ChatState } from '../chat-state.js';
import type { RefuseAway } from '../host-away-refusal.js';
import type { RecordStore } from '../record-store.js';
import type { ComposerDraftStore } from '../composer-drafts.js';
import type { DraftAttachmentStore } from '../draft-attachments.js';
import type { HostAsks } from '../host-asks.js';
import { registerSpawnRoutes } from './spawn.js';
import { registerDetailRoutes } from './detail.js';
import type { ArtifactLive } from '../artifact-live.js';
import type { ChatSubscriptions } from '../pending-work.js';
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
  subscriptions: ChatSubscriptions;
  /** Continue a failed chat: the one gate every surface's Continue goes through (`WsHub.forwardContinue`). */
  continueChat: (chatId: string, surfaceId: string) => Promise<boolean>;
  /** A deleted chat's composer draft and its still-draft attachments go with it. */
  composerDrafts: ComposerDraftStore;
  composerAttachments: DraftAttachmentStore;
  attachmentsDir: string;
  /** Drop the messages and requests the server holds for a chat that was deleted. */
  dropHeld: (chatId: string) => void;
  /** Sends a message and says what became of it (`ServerQueue.outcomeOf`). */
  outcomeOf: ServerQueue['outcomeOf'];
  hostAsks: HostAsks;
  chatStarter: ChatStarter;
  /** Where artifacts (and their archived-state) live. */
  artifactsDir: string;
  /** The data of open pages, and what is done on them. */
  live: ArtifactLive;
  /** Moves a chat that keeps its id to another host: what sending a draft that continues one does. */
  rehome: (move: ChatMove) => Promise<void>;
  idGenerator: () => string;
  refuseAway: RefuseAway;
  /** Override the wait for a host's answer to a change (tests). */
  hostAnswerWaitMs?: number;
  /** Sends a `chat.state` the server produced to every surface. */
  broadcastChatState?: (event: ChatStateEvent) => void;
}

export function registerChatRoutes(app: FastifyInstance, deps: ChatRoutesDeps): void {
  registerSpawnRoutes(app, deps);
  registerDetailRoutes(app, deps);
  registerArtifactRoutes(app, deps);
  registerRunningRoutes(app, deps);
  registerCatalogRoutes(app, deps);
  registerRelayRoutes(app, deps);
  registerActionRoutes(app, deps);
}
