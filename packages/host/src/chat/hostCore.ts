import type { Logger } from 'pino';
import type { ChatStateMap } from '../chatState.js';
import type { MetaStore } from '../meta.js';
import type { ChatEventsPort } from './events.js';

/** What every chat module needs of its host. */
export interface ChatHostCore {
  readonly chatState: ChatStateMap;
  readonly metaStore: MetaStore;
  readonly events: ChatEventsPort;
  readonly logger: Logger;
  now(): number;
  emitState(chatId: string): void;
}
