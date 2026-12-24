import { AccountChooser, AccountDirectory } from './accounts/accountChoice.js';
import type { AccountState } from './accounts/accountState.js';
import { AccountLedger } from './accounts/ledger.js';
import {
  createAvailability,
  HostAvailability,
  ProviderReachability,
  type Availability,
} from './availability/index.js';
import type { DarkWake } from './darkWake.js';
import type { AccountService, ProviderAdapter, ProviderAdapters } from './providerAdapters.js';

/** A credential that always resolves, for tests that do not exercise the gate. */
export const okCredential =
  (accessToken = 'fake-token'): AccountService['resolveCredential'] =>
  async () => ({ ok: true, accessToken });

/**
 * A full AccountService with neutral answers: no held accounts or labels,
 * nothing spent or limited, nowhere to rotate to, host not out of credit, and a
 * credential that resolves. A test overrides only what it exercises.
 */
export function fakeAccountService(overrides: Partial<AccountService> = {}): AccountService {
  return {
    heldAccounts: () => [],
    label: () => undefined,
    spent: () => ({ spent: false }),
    routing: () => undefined,
    resolveCredential: okCredential(),
    limitInfo: () => undefined,
    ...overrides,
  };
}

/** The accounts a test host holds, and the ledger that records what is spent: the host's own shapes over nothing real. */
export function testAccountState(
  accounts: string[] = [],
  o: { now?: () => number } = {},
): AccountState {
  const directory = new AccountDirectory();
  const held = accounts.map((id) => ({ id, label: id, connected: true, server: true as const }));
  for (const provider of ['claude', 'codex', 'acp']) {
    directory.register(provider, { held: () => held, strategy: () => 'priority' });
  }
  const ledger = new AccountLedger({
    ...(o.now ? { now: o.now } : {}),
    poolOf: (id) => directory.poolOf(id),
  });
  return { directory, ledger, chooser: new AccountChooser(directory, ledger) };
}

/**
 * The account service and the availability a host is built on, for tests: the host's own owners over a ledger
 * in memory, the provider always reachable, and the credential the service gives. `accounts` names the accounts
 * a turn may run on, in order; with none, no account is involved and nothing can be spent.
 */
export function withAvailability(
  accountService: AccountService,
  o: {
    darkWake?: DarkWake;
    /** Shared between hosts that stand for one machine's restarts. */
    state?: AccountState;
    reachable?: (origin: string) => Promise<boolean>;
    now?: () => number;
    accounts?: string[];
    /** The provider adapters the owners consult; a stub by default. */
    adapters?: ProviderAdapters;
  } = {},
): { accountService: AccountService; availability: Availability } {
  const state = o.state ?? testAccountState(o.accounts, { ...(o.now ? { now: o.now } : {}) });
  const adapter = {
    accountScope: () => 'claude',
    resolveCredential: accountService.resolveCredential,
  } as unknown as ProviderAdapter;
  const adapters =
    o.adapters ??
    ({ claude: adapter, codex: adapter, acp: adapter } as unknown as ProviderAdapters);
  const availability = createAvailability({
    chooser: state.chooser,
    directory: state.directory,
    ledger: state.ledger,
    accounts: accountService,
    reachability: new ProviderReachability({
      isLinkOnline: () => true,
      serverOrigin: () => 'https://patch.test',
      reachable: o.reachable ?? (async () => true),
    }),
    host: new HostAvailability({
      darkWake: o.darkWake ?? { isFullyAwake: async () => true },
      folderAdvice: async () => null,
    }),
    adapters,
  });
  return { accountService, availability };
}
