// Shared settings (spec/01 § Settings).
//
// The server is the source of truth for every setting that is not tied to one
// host — backend accounts, provider keys, agent behaviour, voice — and every host runs from the copy in the
// last `settings.snapshot` it was sent. A host never changes a shared setting
// itself: a change starts here, is committed here, and is then pushed.
//
// Three files under the account's folder:
//   settings.json        the settings (the account preferences file this grew
//                        out of, so an old one reads as a partial settings)
//   settings-state.json  the version
//   secrets.json         credentials and provider keys, AES-256-GCM
//
// The key to secrets.json is not in the data folder: it is made on first start
// and kept in the Keychain or a systemd credential (`secrets-key/`), so a copy
// or a backup of the data folder cannot be read.
//
// NO FALLBACK, and no refusing to start either: secrets.json that cannot be
// read (its key gone or wrong, or no safe place on this computer to keep it) is
// a PROBLEM the server states in Settings. Until
// it is resolved nothing is sent to any host — a snapshot is a whole statement
// of the accounts, so one sent without them would sign every host out — and no
// secret can be written over the file that still holds them.

import type { SettingsChangedEvent } from '@patch/wire';
import * as accounts from './accounts.js';
import * as acp from './acp.js';
import * as credentials from './credentials.js';
import { Bedrock } from './bedrock.js';
import { Grants } from './grant.js';
import { heldSettingsView } from './held.js';
import { UsageProbe } from './usage-probe.js';
import { HostEvents } from './host-events.js';
import { Renewal } from './renewal.js';
import { Snapshots } from './snapshot.js';
import { SettingsStore } from './store.js';
import type { SharedSettingsOptions } from './types.js';
import { update } from './update.js';

/** The account's shared settings: one committed state every host runs from, and the writes that change it. */
export class SharedSettingsService {
  private readonly store: SettingsStore;
  private readonly snapshots: Snapshots;
  private readonly renewal: Renewal;
  private readonly bedrock: Bedrock;
  private readonly hostEvents: HostEvents;
  private readonly probe: UsageProbe;

  constructor(opts: SharedSettingsOptions) {
    this.store = new SettingsStore(opts, {
      pushed: () => this.snapshots.pushAll(),
      statesMoved: () => this.snapshots.accountStatesChanged(),
    });
    this.snapshots = new Snapshots(this.store);
    this.renewal = new Renewal(this.store, this.snapshots);
    this.bedrock = new Bedrock(this.store, this.snapshots);
    this.probe = new UsageProbe(this.store);
    this.hostEvents = new HostEvents(
      this.store,
      this.snapshots,
      this.bedrock,
      new Grants(this.store, () => this.renewal.renewMcpOAuth()),
      this.probe,
    );
  }

  /** A module function that works on the store, as a method of this service. */
  private bind<A extends unknown[], R>(fn: (store: SettingsStore, ...args: A) => R) {
    return (...args: A): R => fn(this.store, ...args);
  }

  readonly webBotAuthKey: SettingsStore['webBotAuthKey'] = (...a) => this.store.webBotAuthKey(...a);
  readonly current: SettingsStore['current'] = (...a) => this.store.current(...a);
  readonly currentVersion: SettingsStore['currentVersion'] = (...a) =>
    this.store.currentVersion(...a);
  readonly secretsSummary: Snapshots['secretsSummary'] = (...a) =>
    this.snapshots.secretsSummary(...a);
  readonly accountName: Snapshots['accountName'] = (...a) => this.snapshots.accountName(...a);
  readonly accountState: Snapshots['accountState'] = (...a) => this.snapshots.accountState(...a);
  readonly onChanged: Snapshots['onChanged'] = (...a) => this.snapshots.onChanged(...a);
  readonly onAccountStates: Snapshots['onAccountStates'] = (...a) =>
    this.snapshots.onAccountStates(...a);
  readonly hostStates: Snapshots['hostStates'] = (...a) => this.snapshots.hostStates(...a);
  readonly changedEvent: Snapshots['changedEvent'] = (...a) => this.snapshots.changedEvent(...a);
  /** `changedEvent` as a host or its agent may read it (spec/10 § Credentials on a host). */
  readonly heldView = (): SettingsChangedEvent =>
    heldSettingsView(this.snapshots.changedEvent(), this.store.secrets);
  readonly hostOnline = (hostId: string): void => {
    this.snapshots.hostOnline(hostId);
    if (this.store.heldHosts.has(hostId)) this.probe.sendHeld(hostId);
  };
  readonly startCredentialRefresh = (): void => {
    this.renewal.startCredentialRefresh();
    this.probe.start();
  };
  readonly close = (): void => {
    this.renewal.close();
    this.probe.close();
  };
  readonly checkProviderKey: Renewal['checkProviderKey'] = (...a) =>
    this.renewal.checkProviderKey(...a);
  readonly recheckProviderKeys: Renewal['recheckProviderKeys'] = (...a) =>
    this.renewal.recheckProviderKeys(...a);
  readonly refreshCredentials: Renewal['refreshCredentials'] = (...a) =>
    this.renewal.refreshCredentials(...a);
  readonly hostOffline: Bedrock['hostOffline'] = (...a) => this.bedrock.hostOffline(...a);
  readonly addBedrock: Bedrock['addBedrock'] = (...a) => this.bedrock.addBedrock(...a);
  readonly editClaude: Bedrock['editClaude'] = (...a) => this.bedrock.editClaude(...a);
  readonly handleHostEvent: HostEvents['handleHostEvent'] = (...a) =>
    this.hostEvents.handleHostEvent(...a);
  readonly update = this.bind(update);
  readonly accountIds = this.bind(accounts.accountIds);
  readonly addClaude = this.bind(accounts.addClaude);
  readonly connectClaude = this.bind(accounts.connectClaude);
  readonly addCodexApiKey = this.bind(accounts.addCodexApiKey);
  readonly signInChatGPT = this.bind(accounts.signInChatGPT);
  readonly disconnect = this.bind(accounts.disconnect);
  readonly relabel = this.bind(accounts.relabel);
  readonly remove = this.bind(accounts.remove);
  readonly order = this.bind(accounts.order);
  readonly setAuto = this.bind(accounts.setAuto);
  readonly setStrategy = this.bind(accounts.setStrategy);
  readonly addAcpAccount = this.bind(acp.addAcpAccount);
  readonly replaceAcpKey = this.bind(acp.replaceAcpKey);
  readonly orderAcp = this.bind(acp.orderAcp);
  readonly setAcpStrategy = this.bind(acp.setAcpStrategy);
  readonly updateAcpAccount = this.bind(acp.updateAcpAccount);
  readonly removeAcpAccount = this.bind(acp.removeAcpAccount);
  readonly setMcpToken = this.bind(credentials.setMcpToken);
  readonly revokeMcpToken = this.bind(credentials.revokeMcpToken);
  readonly setMcpOAuth = this.bind(credentials.setMcpOAuth);
  readonly revokeMcpOAuth = this.bind(credentials.revokeMcpOAuth);
  readonly setProviderKey = this.bind(credentials.setProviderKey);
  readonly revokeProviderKey = this.bind(credentials.revokeProviderKey);
  readonly setAnthropicWorkspace = this.bind(credentials.setAnthropicWorkspace);
  readonly setEndpointKey = this.bind(credentials.setEndpointKey);
  readonly revokeEndpointKey = this.bind(credentials.revokeEndpointKey);
}
