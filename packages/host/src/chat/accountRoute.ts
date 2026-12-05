/**
 * Which account each chat's turn is running on, and which accounts it has
 * already been bounced between. A chat has no account of its own (spec/10 §
 * Backend credentials): only a turn does, so none of this is persisted.
 */
export class AccountRoute {
  private readonly ranOnMap = new Map<string, string>();
  private readonly tried = new Map<string, Set<string>>();
  private readonly anyAccount = new Set<string>();

  /** The account the chat's latest turn resolved onto; stands after the turn so late usage readings still attribute. */
  readonly ranOn: ReadonlyMap<string, string> = this.ranOnMap;

  setRanOn(chatId: string, accountId: string | undefined): void {
    if (accountId === undefined) this.ranOnMap.delete(chatId);
    else this.ranOnMap.set(chatId, accountId);
  }

  /**
   * The accounts this chat has already been failed over onto for the turn it
   * is getting through. A turn gets one go on each: without this a host whose
   * accounts are all spent re-ran the turn for ever.
   */
  triedOf(chatId: string): ReadonlySet<string> {
    return this.tried.get(chatId) ?? new Set();
  }

  setTried(chatId: string, accounts: ReadonlySet<string>): void {
    this.tried.set(chatId, new Set(accounts));
  }

  /** Run past the chat's account lock for this turn (resumed by hand). */
  allowAnyAccount(chatId: string): void {
    this.anyAccount.add(chatId);
  }

  runsOnAnyAccount(chatId: string): boolean {
    return this.anyAccount.has(chatId);
  }

  /** Every account is eligible again: the situation the tried set recorded is over. */
  forgetTried(chatId: string): void {
    this.tried.delete(chatId);
  }

  /** A turn settled or was stopped: it owes nothing to the accounts it was bounced between. */
  endAttempts(chatId: string): void {
    this.tried.delete(chatId);
    this.anyAccount.delete(chatId);
  }
}
