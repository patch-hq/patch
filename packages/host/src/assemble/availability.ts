import { providerReachable } from '../providerReach.js';
import type { AccountService, ProviderAdapters } from '../providerAdapters.js';
import type { AccountState } from '../accounts/accountState.js';
import type { DarkWake } from '../darkWake.js';
import { checkChatFolderAccess } from '../folderAccess.js';
import {
  createAvailability,
  HostAvailability,
  ProviderReachability,
} from '../availability/index.js';

/** Q1 over this host's three owners: accounts, provider reachability, host state. */
export function assembleAvailability(d: {
  state: AccountState;
  adapters: ProviderAdapters;
  accountService: Pick<AccountService, 'limitInfo' | 'routing'>;
  darkWake: DarkWake;
  isLinkOnline: () => boolean;
  serverOrigin: () => string;
  realProviders: boolean;
}) {
  return createAvailability({
    chooser: d.state.chooser,
    directory: d.state.directory,
    ledger: d.state.ledger,
    adapters: d.adapters,
    accounts: d.accountService,
    reachability: new ProviderReachability({
      isLinkOnline: d.isLinkOnline,
      serverOrigin: d.serverOrigin,
      reachable: d.realProviders ? providerReachable : async () => true,
    }),
    host: new HostAvailability({
      darkWake: d.darkWake,
      folderAdvice: (folder) => checkChatFolderAccess(folder),
    }),
  });
}
