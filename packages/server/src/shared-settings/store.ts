import { z } from 'zod';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  DEFAULT_SHARED_SETTINGS,
  EMPTY_SHARED_SECRETS,
  migrateDeepInfraSettings,
  type ProviderKeyCheck,
  SharedSecrets,
  SharedSettings,
  ProviderKeyId,
  PROVIDERS,
  permissionModeForProviders,
} from '@patch/wire';
import { agentAccessFromSensitiveActions, sensitiveActionsOf } from '@patch/wire/access';
import { generateWebBotAuthKey, parseWebBotAuthKey } from '@patch/wire/web-bot-auth';
import { AccountStateTracker } from '../account-states.js';
import { decrypt, encrypt, KeyMissing, obtainKey } from '../secrets-key/index.js';
import { SettingsError, type SharedSettingsOptions } from './types.js';

/** Server-at-rest format. The identity key is intentionally not in the wire SharedSecrets schema. */
const StoredSecrets = SharedSecrets.extend({
  webBotAuthKey: z.string().min(1).optional(),
}).strict();
type StoredSecrets = z.infer<typeof StoredSecrets>;

export function writeAtomic(path: string, text: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, text, mode !== undefined ? { encoding: 'utf8', mode } : 'utf8');
  renameSync(tmp, path);
}

/** Delete from `raw` every key `issues` says its schema does not have; returns their dotted paths. */
function dropUnknownKeys(raw: unknown, issues: z.ZodIssue[]): string[] {
  return issues.flatMap((issue) => {
    if (issue.code !== 'unrecognized_keys') return [];
    const holder = issue.path.reduce<Record<string | number, unknown>>(
      (at, step) => at[step] as Record<string | number, unknown>,
      raw as Record<string | number, unknown>,
    );
    return issue.keys.map((key) => {
      delete holder[key];
      return [...issue.path, key].join('.');
    });
  });
}

/** The settings older apps and hosts read, worked out from `agentAccess` and `permissionModes`: nothing else sets them. */
const withDerived = (settings: SharedSettings): SharedSettings => ({
  ...settings,
  sensitiveActions: sensitiveActionsOf(settings.agentAccess),
  agentsControlChats: settings.agentAccess.patch === 'allow',
  permissionModeDefault:
    settings.permissionModes['claude'] ?? DEFAULT_SHARED_SETTINGS.permissionModeDefault,
});

/**
 * A file from before `agentAccess` holds `sensitiveActions` and one `permissionModeDefault` for every
 * provider. Each becomes its successor, and the per-chat allowances file, which the new levels replace, goes.
 */
function upgraded(
  had: (key: string) => boolean,
  read: Partial<SharedSettings>,
): Partial<SharedSettings> {
  return {
    ...read,
    ...(had('agentAccess')
      ? {}
      : { agentAccess: agentAccessFromSensitiveActions(read.sensitiveActions ?? 'ask') }),
    ...(had('permissionModes') || read.permissionModeDefault === undefined
      ? {}
      : {
          permissionModes: Object.fromEntries(
            PROVIDERS.map(({ id }) => [
              id,
              permissionModeForProviders(read.permissionModeDefault!, [id]),
            ]),
          ),
        }),
  };
}

export class SettingsStore {
  settings: SharedSettings;
  secrets: StoredSecrets = structuredClone(EMPTY_SHARED_SECRETS);
  version = 0;
  key: Buffer | undefined;
  /** Why the stored secrets cannot be used, when they cannot (see header). */
  problem: string | undefined;
  /**
   * Hosts that run Bedrock accounts: added when a host reports `awsProfiles`,
   * removed only when it reports `host.host` without them. Persisted, so the
   * first snapshot after a restart, which may go out before the host's
   * `host.host`, still carries the host's own Bedrock accounts.
   */
  bedrockHosts = new Set<string>();
  /**
   * Hosts that have spoken protocol 21: they are never sent a credential in a
   * snapshot again, whatever protocol a later hello claims. Persisted.
   */
  heldHosts = new Set<string>();
  /** The one state per account (spec/10 § Account states). */
  readonly accountStates: AccountStateTracker;
  /** Held in memory and shown beside the accounts and keys they are about. */
  readonly renewalErrors = new Map<string, string>();
  readonly mcpOAuthErrors = new Map<string, string>();
  /** Latest live check of each saved key: rerun at start and hourly. */
  readonly keyChecks = new Map<ProviderKeyId, ProviderKeyCheck>();
  /**
   * Bedrock accounts whose host last said their profile is not signed in. In
   * memory: the host restates it on connect and every check after.
   */
  readonly bedrockSignedOut = new Set<string>();
  /** Each host's latest read of the ElevenLabs speech models its calls can use (`host.host` → `voiceCatalog`). */
  readonly speechModelReads = new Map<string, { call: string[]; listed: string[] }>();
  readonly settingsPath: string;
  readonly statePath: string;
  readonly secretsPath: string;

  constructor(
    readonly opts: SharedSettingsOptions,
    private readonly hooks: { pushed(): void; statesMoved(): void },
  ) {
    this.settingsPath = join(opts.dataDir, 'settings.json');
    this.statePath = join(opts.dataDir, 'settings-state.json');
    this.secretsPath = join(opts.dataDir, 'secrets.json');
    this.settings = this.loadSettings();
    if (existsSync(this.statePath)) {
      const state = JSON.parse(readFileSync(this.statePath, 'utf8')) as {
        version?: number;
        bedrockHosts?: string[];
        heldHosts?: string[];
      };
      this.version = state.version ?? 0;
      this.bedrockHosts = new Set(state.bedrockHosts ?? []);
      this.heldHosts = new Set(state.heldHosts ?? []);
    }
    this.accountStates = new AccountStateTracker({
      path: join(opts.dataDir, 'account-states.json'),
      logger: opts.logger,
      ...(opts.now ? { now: opts.now } : {}),
      onChange: () => hooks.statesMoved(),
    });
    this.loadSecrets();
    this.provisionWebBotIdentity();
  }

  provisionWebBotIdentity(): void {
    if (this.problem !== undefined) return;
    let changed = false;
    if (!this.secrets.webBotAuthKey) {
      this.secrets.webBotAuthKey = generateWebBotAuthKey();
      changed = true;
      this.opts.logger?.info('shared settings: created this deployment’s Web Bot Auth identity');
    }
    const key = parseWebBotAuthKey(this.secrets.webBotAuthKey);
    if (this.settings.agentIdentity.name === 'Patch') {
      this.settings.agentIdentity.name = `Patch agent ${key.keyId.slice(0, 8)}`;
      changed = true;
    }
    if (changed) {
      this.version += 1;
      this.persist({ secrets: true });
    }
  }

  webBotAuthKey(): string {
    this.requireSecrets();
    const value = this.secrets.webBotAuthKey;
    if (!value)
      throw new SettingsError(503, 'identity_unavailable', 'Web Bot Auth identity is unavailable');
    parseWebBotAuthKey(value);
    return value;
  }

  /**
   * Read the key and the secrets it locks, making a key if this server has
   * never held any secrets. Anything wrong becomes `problem`, never a crash.
   */
  loadSecrets(): void {
    const cannot = "The stored accounts and keys can't be read";
    try {
      this.key = obtainKey(this.opts.keyStore, this.opts.dataDir);
    } catch (err) {
      this.problem =
        err instanceof KeyMissing
          ? `${cannot}: this server no longer has the key that locks them. Delete ${this.secretsPath} and add the accounts and keys again.`
          : `${cannot}: ${(err as Error).message}`;
    }
    if (this.key && existsSync(this.secretsPath)) {
      try {
        this.secrets = StoredSecrets.parse(
          JSON.parse(decrypt(this.key, readFileSync(this.secretsPath, 'utf8'), this.secretsPath)),
        );
      } catch (err) {
        this.problem = `${cannot}: ${(err as Error).message}. Sign in again, or delete ${this.secretsPath} and add the accounts and keys again.`;
      }
    }
    if (this.problem) {
      this.opts.logger?.error(
        { problem: this.problem },
        'shared settings: secrets unreadable — nothing is sent to hosts',
      );
    }
  }

  /** Whether settings reach hosts at all: not while the secrets are unreadable. */
  get syncing(): boolean {
    return this.problem === undefined;
  }

  /** Refuse a change to the secrets while they cannot be read or written. */
  requireSecrets(): void {
    if (this.problem !== undefined)
      throw new SettingsError(503, 'secrets_unreadable', this.problem);
  }

  private loadSettings(): SharedSettings {
    if (!existsSync(this.settingsPath)) return structuredClone(DEFAULT_SHARED_SETTINGS);
    // A key the file lacks gains its default. A key that is present but wrong is a corrupt file, and
    // that stops the server. A key this server does not have, at any depth, is one a release
    // retired (or a newer release added): it is dropped and said in the log, never a reason to
    // stop — a retired setting left in the file has crash-looped servers on upgrade.
    const raw: unknown = migrateDeepInfraSettings(
      JSON.parse(readFileSync(this.settingsPath, 'utf8')),
    );
    const Stored = SharedSettings.partial().strict();
    const unknown = dropUnknownKeys(raw, Stored.safeParse(raw).error?.issues ?? []);
    if (unknown.length > 0) {
      this.opts.logger?.warn(
        { keys: unknown },
        `shared settings: ignoring keys this server does not have in ${this.settingsPath}`,
      );
    }
    const parsed = Stored.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`${this.settingsPath} is not valid settings: ${parsed.error.message}`);
    }
    const had = (key: string) => key in (raw as object);
    const settings = withDerived({
      ...structuredClone(DEFAULT_SHARED_SETTINGS),
      ...upgraded(had, parsed.data),
    });
    if (!had('agentAccess') || !had('permissionModes')) {
      // The new file is the only record that this ran: a stop before it runs it again, and one after does not.
      writeAtomic(this.settingsPath, JSON.stringify(settings, null, 2));
      rmSync(join(dirname(this.settingsPath), 'always-allowed.json'), { force: true });
    }
    return settings;
  }

  persist(opts: { secrets: boolean }): void {
    writeAtomic(this.settingsPath, JSON.stringify(this.settings, null, 2));
    writeAtomic(
      this.statePath,
      JSON.stringify(
        {
          version: this.version,
          bedrockHosts: [...this.bedrockHosts],
          heldHosts: [...this.heldHosts],
        },
        null,
        2,
      ),
    );
    if (opts.secrets) {
      if (this.problem !== undefined || !this.key) {
        throw new SettingsError(503, 'secrets_unreadable', this.problem ?? 'No secrets key');
      }
      writeAtomic(this.secretsPath, encrypt(this.key, JSON.stringify(this.secrets)), 0o600);
    }
  }

  current(): SharedSettings {
    return structuredClone(this.settings);
  }

  currentVersion(): number {
    return this.version;
  }

  commit(opts: { secrets: boolean }): void {
    this.settings = withDerived(this.settings);
    this.version += 1;
    this.persist(opts);
    this.hooks.pushed();
  }
}
