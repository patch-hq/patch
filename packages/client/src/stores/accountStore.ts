// Every in-memory store is made here, so that leaving an account empties it without anyone having
// to remember to. An account store holds what the account's server answered or what its person
// typed; a device store holds a fact about this device, and says why it outlives a sign-out.

import { create, type StateCreator, type StoreApi, type UseBoundStore } from 'zustand';

const forgetters: (() => void)[] = [];

export function createAccountStore<T>(init: StateCreator<T>): UseBoundStore<StoreApi<T>> {
  const store = create<T>(init);
  forgetters.push(() => store.setState(store.getInitialState(), true));
  return store;
}

/** `account` is the part of a device store that is the account's, put back to this when the account is left. */
export function createDeviceStore<T>(
  _reason: string,
  init: StateCreator<T>,
  account: Partial<T> = {},
): UseBoundStore<StoreApi<T>> {
  const store = create<T>(init);
  if (Object.keys(account).length > 0) forgetters.push(() => store.setState(account));
  return store;
}

/** The account is being left: every account store goes back to its first state. */
export function forgetAccount(): void {
  for (const forget of forgetters) forget();
}
