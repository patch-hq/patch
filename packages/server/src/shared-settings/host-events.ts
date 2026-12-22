import { type WireEvent } from '@patch/wire';
import { type SettingsStore } from './store.js';
import { addCodexAccount } from './accounts.js';
import { type Snapshots } from './snapshot.js';
import { type Bedrock } from './bedrock.js';

export class HostEvents {
  constructor(
    private readonly store: SettingsStore,
    private readonly snapshots: Snapshots,
    private readonly bedrock: Bedrock,
  ) {}

  handleHostEvent(event: WireEvent): void {
    switch (event.type) {
      case 'settings.applied':
        this.snapshots.applied.set(event.hostId, {
          version: event.version,
          ...(event.error ? { error: event.error } : {}),
        });
        if (event.error) {
          this.store.opts.logger?.warn(
            { hostId: event.hostId, version: event.version, err: event.error },
            'shared settings: a host could not apply the snapshot',
          );
        }
        this.snapshots.broadcastChanged();
        return;
      case 'host.account':
        this.bedrock.observeBedrockSignIn(event);
        this.store.accountStates.observe(event);
        return;
      case 'host.host': {
        this.bedrock.observeAwsProfiles(event.hostId, event.awsProfiles);
        const entry = event.voiceCatalog.elevenlabs;
        if (entry?.speechModels) {
          const call = entry.speechModels.map((m) => m.id);
          this.store.speechModelReads.set(event.hostId, {
            call,
            listed: [...call, ...(entry.unavailableSpeechModels ?? []).map((m) => m.id)],
          });
        } else this.store.speechModelReads.delete(event.hostId);
        return;
      }
      case 'patch.aws_profile_check.response': {
        const p = this.bedrock.profileChecks.get(event.requestId);
        if (!p || p.hostId !== event.hostId) return;
        clearTimeout(p.timer);
        this.bedrock.profileChecks.delete(event.requestId);
        p.resolve(event);
        return;
      }
      case 'host.account_spend':
        this.bedrock.addBedrockSpend(event);
        return;
      case 'settings.secret_update':
        this.secretUpdate(event.hostId, event.update);
        return;
      case 'settings.account_signed_in':
        addCodexAccount(
          this.store,
          event.account,
          `signed in on ${this.store.opts.hostName(event.hostId)}`,
        );
        return;
      default:
        return;
    }
  }

  secretUpdate(
    hostId: string,
    update: Extract<WireEvent, { type: 'settings.secret_update' }>['update'],
  ): void {
    this.store.opts.logger?.warn(
      { hostId, accountId: update.accountId },
      'Host credential update ignored: provider refresh is owned by the server',
    );
  }
}
