import { harnessTraitsForModel, type CredentialRejection } from '../harnesses.js';
import type { ChatHostCore } from './hostCore.js';

export interface CredentialRejectionHost extends ChatHostCore {
  readonly hostId: string;
}

/** The provider refusing this host's credential: told to Settings and said in the chat, never answered with an API-key fallback. */
export class CredentialRejections {
  constructor(private readonly host: CredentialRejectionHost) {}

  /** The provider's own way of refusing the credential, when `message` is it. */
  match(chatId: string, message: string): CredentialRejection | undefined {
    const traits = harnessTraitsForModel(this.host.chatState.get(chatId)?.model);
    return traits.credentialRejection?.matches(message) ? traits.credentialRejection : undefined;
  }

  emit(chatId: string, rawMessage: string, userMessageSeq?: number): void {
    const { host } = this;
    const traits = harnessTraitsForModel(host.chatState.get(chatId)?.model);
    const rejection = traits.credentialRejection!;
    host.events.emit({
      type: 'host.unauthenticated',
      hostId: host.hostId,
      backendId: traits.backendId,
      reason: rejection.reason(rawMessage),
    });
    host.events.emit({
      type: 'chat.error',
      chatId,
      error: { code: rejection.code, message: rejection.message(host.hostId) },
      seq: host.events.nextSeq(chatId),
      ...(userMessageSeq !== undefined ? { causeSeq: userMessageSeq } : {}),
    });
    host.logger.error(
      { chatId, rawMessage, backendId: traits.backendId },
      "the provider rejected this host's credential; treating as unauthenticated (NO API-key fallback)",
    );
  }
}
