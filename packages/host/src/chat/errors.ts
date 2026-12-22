import { isReservedSpecialThread, modelHasCapability, type ProviderCapability } from '@patch/wire';
import type { ChatPart } from './context.js';

/** Special threads hold fixed sidebar slots, so the lifecycle moves that need an ordinary chat refuse them. */
export function assertOrdinaryThread(chatId: string, verb: string, past: string): void {
  if (isReservedSpecialThread(chatId)) {
    throw new Error(`${verb}: ${chatId} is a special thread and cannot be ${past}`);
  }
}

export class ChatNotFoundError extends Error {
  constructor(chatId: string) {
    super(`chat not found: ${chatId}`);
    this.name = 'ChatNotFoundError';
  }
}

/**
 * A spawn named no model on a host that has never read a model catalogue
 * successfully (spec/04 § Spawn). NO FALLBACK: running it on a hard-coded model
 * id would silently pick a model nobody chose.
 */
export class NoModelCatalogueError extends Error {
  readonly code = 'no_model_catalogue' as const;
  /**
   * `reason` is supplied when the catalogue could not be READ just now (a model
   * change has to check the id against it — spec/04 § Model), as against the
   * spawn case, where the host has simply never read one. Both leave the
   * caller with no list to pick from, so they share a code, but the provider's
   * own complaint is worth carrying when there is one.
   */
  constructor(hostId: string, reason?: string) {
    super(
      reason === undefined
        ? `host ${hostId} has never read a model catalogue, so it has no last-used model; ` +
            `name a model on the spawn or connect the backend credential on that host`
        : `host ${hostId} could not read its model catalogue, so the model could not be ` +
            `checked: ${reason}`,
    );
    this.name = 'NoModelCatalogueError';
  }
}

/**
 * A model change named a model this host's catalogue does not offer (spec/04 §
 * Model). NO FALLBACK: the chat stays on the model it was already running,
 * rather than being rounded to a near match or dropped onto the host's
 * last-used model, either of which would run the next turn on a model the user
 * did not pick while the surface showed the one they did.
 */
export class UnknownModelError extends Error {
  readonly code = 'unknown_model' as const;
  constructor(hostId: string, model: string) {
    super(`host ${hostId} offers no model with id: ${model}`);
    this.name = 'UnknownModelError';
  }
}

/**
 * A `chat.model_request` named a model of another provider (spec/04 § Model,
 * § Provider switches). A chat keeps one provider for its life: a switch
 * starts a new chat linked to this one, drafted by the server. The chat stays
 * on the model it was on. The Manager are the exception: they
 * change provider in place, on a fresh session (spec/06).
 */
export class ProviderSwitchNeedsNewChatError extends Error {
  readonly code = 'provider_switch_needs_new_chat' as const;
  constructor(chatId: string, from: string, to: string) {
    super(
      `chat ${chatId} runs on ${from}; ${to} is another provider, so switching starts a new linked chat`,
    );
    this.name = 'ProviderSwitchNeedsNewChatError';
  }
}

/**
 * A request for something the chat's provider does not declare (spec/02 §
 * Provider adapters). Features follow declared capability: the host refuses
 * rather than doing a lesser version of it.
 */
export class CapabilityUnsupportedError extends Error {
  readonly code = 'capability_unsupported' as const;
  constructor(
    readonly chatId: string,
    readonly capability: ProviderCapability,
  ) {
    super(`${CAPABILITY_ACTION[capability]} is not supported by this chat's provider`);
    this.name = 'CapabilityUnsupportedError';
  }
}

/** How each capability is named when a request for it is refused. */
const CAPABILITY_ACTION: Record<ProviderCapability, string> = {
  resume: 'resuming the session',
  editAtMessage: 'editing a message',
  rewind: 'rewinding the chat',
  branchAtTurn: 'a side thread',
  disableNativeTools: "switching off the provider's native tools",
  interrupt: 'interrupting a turn',
  steer: 'adding input to a running turn',
  systemPrompt: 'a system prompt',
};

/**
 * A `chat.effort_request` landed on a chat whose current model is not on the
 * Claude backend (spec/04 § Effort). NO FALLBACK: Codex has no equivalent
 * option, so there is nothing to round the request to — the chat's effort is
 * left exactly as it was.
 */
export class EffortNotSupportedError extends Error {
  readonly code = 'effort_not_supported' as const;
  constructor(chatId: string, model: string | undefined) {
    super(`chat ${chatId} is on model ${model ?? '(none)'}, which has no effort levels`);
    this.name = 'EffortNotSupportedError';
  }
}

export class FolderNotFoundError extends Error {
  constructor(folder: string) {
    super(`folder does not exist or is not a directory: ${folder}`);
    this.name = 'FolderNotFoundError';
  }
}

/**
 * Features follow declared capability (spec/02 § Provider adapters). True when the chat's provider does not
 * declare `capability`: the refusal has been said to every surface as `capability_unsupported` and logged, and the
 * caller does nothing more.
 */
export function refuseUnlessCapable(
  host: ChatPart<'chatEvents' | 'metaStore'>,
  chatId: string,
  capability: ProviderCapability,
): boolean {
  const model = host.chatState.get(chatId)?.model ?? host.metaStore.read(chatId)?.model;
  if (modelHasCapability(model, capability)) return false;
  const refused = new CapabilityUnsupportedError(chatId, capability);
  host.chatEvents.emit({
    type: 'chat.error',
    chatId,
    error: { code: refused.code, message: refused.message },
  });
  host.logger.warn({ chatId, capability }, `refused: provider lacks ${capability}`);
  return true;
}
