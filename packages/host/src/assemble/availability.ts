import type { AccountState } from '../accounts/accountState.js';
import {
  AccountAvailability,
  createAvailability,
  HostAvailability,
  ProviderReachability,
} from '../availability/index.js';
import type { DarkWake } from '../darkWake.js';
import { checkChatFolderAccess } from '../folderAccess.js';
import type { AccountService, ProviderAdapters } from '../providerAdapters.js';
import { providerReachable } from '../providerReach.js';

/** Q1 over this host's three owners: accounts, provider reachability, host state. */
export function assembleAvailability(d: {
  state: AccountState;
  accountService: Pick<AccountService, 'limitInfo' | 'routing'>;
  adapters: ProviderAdapters;
  darkWake: DarkWake;
  isLinkOnline: () => boolean;
  realProviders: boolean;
}) {
  return createAvailability({
    accounts: new AccountAvailability(d.state, d.adapters, d.accountService),
    reachability: new ProviderReachability({
      isLinkOnline: d.isLinkOnline,
      reachable: d.realProviders ? providerReachable : async () => true,
    }),
    host: new HostAvailability({
      darkWake: d.darkWake,
      folderAdvice: (folder) =>
        process.platform === 'darwin' ? checkChatFolderAccess(folder) : Promise.resolve(null),
    }),
    adapters: d.adapters,
  });
}
