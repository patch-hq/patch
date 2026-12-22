import type { ChatAccountAsk } from '../providerAdapters.js';
import type { ChatState } from '../chatState.js';

/** The key an account is kept under: the chat's own turn under the chat, a side branch's turn under its branch. */
export const accountKey = (chatId: string, track: string | undefined): string =>
  track === undefined ? chatId : `${chatId}\0${track}`;

/** What the account service needs to know of a chat: its model, its pin and the account its live session is on. */
export function accountAsk(
  state:
    | Pick<ChatState, 'model' | 'preferredAccountId' | 'sessionId' | 'sessionAccountId'>
    | undefined,
): ChatAccountAsk {
  return {
    model: state?.model,
    ...(state?.preferredAccountId !== undefined
      ? { preferredAccountId: state.preferredAccountId }
      : {}),
    ...(state?.sessionId !== undefined && state.sessionAccountId !== undefined
      ? { sessionAccountId: state.sessionAccountId }
      : {}),
  };
}

/** The account each chat's latest turn ran on. A chat has no account of its own: only a turn does, so none of this is persisted. */
export class AccountRoute {
  private readonly ranOnMap = new Map<string, string>();

  /** The account the chat's latest turn resolved onto; stands after the turn so late usage readings still attribute. */
  readonly ranOn: ReadonlyMap<string, string> = this.ranOnMap;

  setRanOn(chatId: string, accountId: string | undefined): void {
    if (accountId === undefined) this.ranOnMap.delete(chatId);
    else this.ranOnMap.set(chatId, accountId);
  }
}
