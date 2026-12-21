import { PROMPT_CATALOGUE, type VoiceRelayInstructions } from '@patch/wire';

/** The relay instructions as the catalogue ships them. */
export const defaultRelay = (): VoiceRelayInstructions => ({
  handoffAnswer: PROMPT_CATALOGUE.get('voice.relay.handoff-answer').default,
  chatReply: PROMPT_CATALOGUE.get('voice.relay.chat-reply').default,
  unprompted: PROMPT_CATALOGUE.get('voice.relay.unprompted').default,
  failure: PROMPT_CATALOGUE.get('voice.relay.failure').default,
});
