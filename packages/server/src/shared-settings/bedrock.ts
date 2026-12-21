import { randomUUID } from 'node:crypto';
import {
  type SharedClaudeAccount,
  type WireEvent,
  type AwsProfileInfo,
  type PatchAwsProfileCheckResponseEvent,
  bedrockMonth,
  BEDROCK_SPEND_IDS_KEPT,
} from '@patch/wire';
import { SettingsError, type BedrockAccountInput, type ClaudeAccountEdit } from './types.js';
import { type SettingsStore } from './store.js';
import { placeByAuto } from './accounts.js';
import { type Snapshots } from './snapshot.js';

export class Bedrock {
  /**
   * Each host's AWS profiles from its latest `host.host`; a host is here only
   * when it reported them, which is what says it runs Bedrock accounts.
   */
  private readonly awsProfiles = new Map<string, AwsProfileInfo[]>();
  readonly profileChecks = new Map<
    string,
    {
      hostId: string;
      resolve: (e: PatchAwsProfileCheckResponseEvent) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(
    private readonly store: SettingsStore,
    private readonly snapshots: Snapshots,
  ) {}

  /**
   * A host's AWS profiles. Whether it reports them at all is whether it can
   * run a Bedrock account, so a host that gains or loses that is sent a fresh
   * snapshot with or without its Bedrock accounts.
   */
  observeAwsProfiles(hostId: string, profiles: AwsProfileInfo[] | undefined): void {
    const before = this.store.bedrockHosts.has(hostId);
    if (profiles) {
      this.awsProfiles.set(hostId, profiles);
      this.store.bedrockHosts.add(hostId);
    } else {
      this.awsProfiles.delete(hostId);
      this.store.bedrockHosts.delete(hostId);
    }
    if (before === (profiles !== undefined)) return;
    this.store.persist({ secrets: false });
    if (!this.store.secrets.claude.some((a) => a.bedrock?.hostId === hostId)) return;
    if (this.store.syncing && this.store.opts.onlineHostIds().includes(hostId)) {
      this.store.opts.sendToHost(hostId, this.snapshots.snapshotFor(hostId));
    }
  }

  /** A Bedrock account's host says whether its profile is signed in (`connected`). Only its own host is heard. */
  observeBedrockSignIn(event: Extract<WireEvent, { type: 'host.account' }>): void {
    for (const summary of event.accounts ?? []) {
      const account = this.store.secrets.claude.find((a) => a.id === summary.id);
      if (!account?.bedrock || account.bedrock.hostId !== event.hostId) continue;
      if (summary.connected) this.store.bedrockSignedOut.delete(account.id);
      else this.store.bedrockSignedOut.add(account.id);
    }
  }

  /**
   * What a turn or one-shot call on a Bedrock account cost (spec/10 § Spending
   * caps): added to the month it ran in, a new month starting from nothing.
   * Persisted and pushed, so a restart never forgets it and the host sees the cap.
   */
  addBedrockSpend(event: Extract<WireEvent, { type: 'host.account_spend' }>): void {
    const account = this.store.secrets.claude.find((a) => a.id === event.accountId);
    if (!account?.bedrock) {
      this.store.opts.logger?.warn(
        { hostId: event.hostId, accountId: event.accountId },
        'shared settings: spend reported for an account that is not a Bedrock account — ignored',
      );
      return;
    }
    if (account.bedrock.hostId !== event.hostId) {
      this.store.opts.logger?.warn(
        { hostId: event.hostId, accountId: event.accountId, owner: account.bedrock.hostId },
        'shared settings: spend reported by a host the Bedrock account is not on — ignored',
      );
      return;
    }
    if (this.store.problem !== undefined) {
      this.store.opts.logger?.error(
        { accountId: event.accountId, costUsd: event.costUsd },
        'shared settings: Bedrock spend not recorded — the secrets cannot be written',
      );
      return;
    }
    const month = bedrockMonth(event.at);
    const b = account.bedrock;
    if (month < b.spentMonth) {
      this.store.opts.logger?.warn(
        { accountId: event.accountId, month, current: b.spentMonth, costUsd: event.costUsd },
        'shared settings: Bedrock spend for a month already closed — not counted',
      );
      return;
    }
    if (event.costUsd === 0 && month === b.spentMonth) return;
    // A spend comes through the host's outbox, which resends whatever was not
    // acknowledged: one already added (its acknowledgement lost with the link,
    // or the server restarted) is not added twice. Ids are kept with the
    // spend, so this holds across a restart; a host from before `spendId` is
    // told apart by when and what it spent.
    const spendId = event.spendId ?? `legacy:${event.at}:${event.costUsd}`;
    const sameMonth = month === b.spentMonth;
    const applied = sameMonth ? (b.spendIds ?? []) : [];
    if (applied.includes(spendId)) return;
    account.bedrock = {
      ...b,
      spentUsd: (sameMonth ? b.spentUsd : 0) + event.costUsd,
      spentMonth: month,
      spendIds: [...applied, spendId].slice(-BEDROCK_SPEND_IDS_KEPT),
    };
    this.store.commit({ secrets: true });
  }

  /**
   * Ask a host whether an AWS profile exists there and is signed in. Nothing
   * can be checked on a host that is offline or cannot run Bedrock accounts.
   */
  async checkAwsProfile(
    hostId: string,
    awsProfile: string,
  ): Promise<PatchAwsProfileCheckResponseEvent> {
    const name = this.store.opts.hostName(hostId);
    if (!this.store.opts.onlineHostIds().includes(hostId)) {
      throw new SettingsError(409, 'host_offline', this.store.opts.hostGone(hostId));
    }
    if (!this.awsProfiles.has(hostId)) {
      throw new SettingsError(
        409,
        'bedrock_unsupported',
        `${name} cannot run Amazon Bedrock accounts; update Patch on it first`,
      );
    }
    const requestId = randomUUID();
    const answer = await new Promise<PatchAwsProfileCheckResponseEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.profileChecks.delete(requestId);
        reject(new SettingsError(504, 'daemon_timeout', `${name} did not answer`));
      }, this.store.opts.profileCheckTimeoutMs ?? 20_000);
      this.profileChecks.set(requestId, { hostId, resolve, reject, timer });
      this.store.opts.sendToHost(hostId, {
        type: 'patch.aws_profile_check.request',
        requestId,
        hostId,
        awsProfile,
      });
    });
    if (!answer.exists) {
      throw new SettingsError(
        400,
        'profile_not_found',
        `${name} has no AWS profile ${awsProfile}${answer.error ? `: ${answer.error}` : ''}`,
      );
    }
    return answer;
  }

  /** The row already using this host's profile, other than `exceptId`. */
  bedrockClash(hostId: string, awsProfile: string, exceptId?: string) {
    return this.store.secrets.claude.find(
      (a) =>
        a.id !== exceptId && a.bedrock?.hostId === hostId && a.bedrock.awsProfile === awsProfile,
    );
  }

  refuseBedrockClash(hostId: string, awsProfile: string, exceptId?: string): void {
    const clash = this.bedrockClash(hostId, awsProfile, exceptId);
    if (clash) {
      throw new SettingsError(
        409,
        'duplicate_account',
        `${this.store.opts.hostName(hostId)}'s AWS profile ${awsProfile} is already ${clash.label}`,
      );
    }
  }

  /** Signed in, signed out, or not known (no AWS CLI on the host): only `false` marks it. */
  recordProfileCheck(accountId: string, answer: PatchAwsProfileCheckResponseEvent): void {
    if (answer.signedIn === false) this.store.bedrockSignedOut.add(accountId);
    else this.store.bedrockSignedOut.delete(accountId);
  }

  /**
   * Add a Claude on Amazon Bedrock account (spec/10 § Signing in): its host
   * checks the profile first. Missing → refused; signed out → stored signed
   * out; host offline → nothing stored. Off the order unless sent `auto`.
   */
  async addBedrock(input: BedrockAccountInput): Promise<SharedClaudeAccount> {
    this.store.requireSecrets();
    const label = input.label.trim();
    if (!label) throw new SettingsError(400, 'invalid_input', 'A name cannot be empty');
    this.refuseBedrockClash(input.hostId, input.awsProfile);
    const answer = await this.checkAwsProfile(input.hostId, input.awsProfile);
    // Checked again: the same profile may have been added while the host answered.
    this.refuseBedrockClash(input.hostId, input.awsProfile);
    const now = (this.store.opts.now ?? Date.now)();
    const account: SharedClaudeAccount = {
      id: randomUUID(),
      label,
      credential: null,
      auto: input.auto ?? false,
      bedrock: {
        hostId: input.hostId,
        awsProfile: input.awsProfile,
        awsRegion: input.awsRegion,
        regionPrefix: input.regionPrefix,
        monthlyCapUsd: input.monthlyCapUsd,
        spentUsd: 0,
        spentMonth: bedrockMonth(now),
      },
    };
    this.recordProfileCheck(account.id, answer);
    this.store.secrets.claude = placeByAuto([...this.store.secrets.claude, account], account);
    this.store.opts.logger?.info(
      { accountId: account.id, hostId: input.hostId, signedIn: answer.signedIn },
      'shared settings: Bedrock account added',
    );
    this.store.commit({ secrets: true });
    return account;
  }

  /**
   * Change a Bedrock account's row: host, profile, region, where requests run
   * and the cap. A new host or profile is checked first, as an add is.
   */
  async editClaude(accountId: string, edit: ClaudeAccountEdit): Promise<void> {
    this.store.requireSecrets();
    const found = this.store.secrets.claude.find((a) => a.id === accountId);
    if (!found) throw new SettingsError(404, 'account_not_found', `No Claude account ${accountId}`);
    if (!found.bedrock) {
      throw new SettingsError(
        400,
        'invalid_input',
        `${found.label} is not an Amazon Bedrock account`,
      );
    }
    let answer: PatchAwsProfileCheckResponseEvent | undefined;
    if (found.bedrock) {
      const hostId = edit.hostId ?? found.bedrock.hostId;
      const awsProfile = edit.awsProfile ?? found.bedrock.awsProfile;
      if (hostId !== found.bedrock.hostId || awsProfile !== found.bedrock.awsProfile) {
        this.refuseBedrockClash(hostId, awsProfile, accountId);
        answer = await this.checkAwsProfile(hostId, awsProfile);
        this.refuseBedrockClash(hostId, awsProfile, accountId);
      }
    }
    // Looked up again: the account may have gone while the host answered.
    const account = this.store.secrets.claude.find((a) => a.id === accountId);
    if (!account)
      throw new SettingsError(404, 'account_not_found', `No Claude account ${accountId}`);
    if (account.bedrock) {
      account.bedrock = {
        ...account.bedrock,
        ...(edit.hostId !== undefined ? { hostId: edit.hostId } : {}),
        ...(edit.awsProfile !== undefined ? { awsProfile: edit.awsProfile } : {}),
        ...(edit.awsRegion !== undefined ? { awsRegion: edit.awsRegion } : {}),
        ...(edit.regionPrefix !== undefined ? { regionPrefix: edit.regionPrefix } : {}),
        ...(edit.monthlyCapUsd !== undefined ? { monthlyCapUsd: edit.monthlyCapUsd } : {}),
      };
      if (answer) {
        // A new profile: what was said about the old one no longer holds.
        this.recordProfileCheck(account.id, answer);
        this.store.accountStates.credentialReplaced(account.id);
      }
    }
    this.store.commit({ secrets: true });
  }

  hostOffline(hostId: string): void {
    for (const [requestId, p] of this.profileChecks) {
      if (p.hostId !== hostId) continue;
      clearTimeout(p.timer);
      this.profileChecks.delete(requestId);
      p.reject(
        new SettingsError(409, 'host_offline', `${this.store.opts.hostName(hostId)} went offline`),
      );
    }
  }
}
