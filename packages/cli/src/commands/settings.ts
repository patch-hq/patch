// `patch settings`, `patch accounts`, `patch keys` — the shared settings
// (spec/01 § Settings, spec/17 § Commands).
//
// These change what every host runs on, so they go to the SERVER wherever the
// CLI runs — never a host's own socket. With no server reachable they fail,
// naming it, rather than changing one host behind the others' backs.

import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { Command } from 'commander';
import {
  describeOwnSetting,
  invalidOwnSettingValue,
  ownSettingsGroups,
  type LockableAccount,
  type OwnSetting,
  accountsKeyForBackend,
  BedrockRegionPrefix,
  bedrockSpentThisMonth,
  providerByName,
  providerDescriptor,
  PROVIDERS,
  type ProviderBackendId,
  type SettingsChangedEvent,
  type SharedSettings,
} from '@patch/wire';
import {
  choiceOptions,
  describeValue,
  parseOnOff,
  validateNumber,
  validateText,
  validateTime,
  writePath,
  type Validation,
} from '@patch/wire/settings';
import {
  accountsList,
  accountsOrder,
  accountsStrategy,
  type RouteInput,
} from '@patch/wire/control';
import type { CommonOpts } from './_common.js';
import { confirmed, emitJson, emitText, getTransport, run, secretFrom } from './_common.js';
import { resolveHost } from './hosts.js';
import { usageLine } from './accountUsageLines.js';
import { CLI_SETTINGS, type CliEntry } from './settingKeys.js';

type SharedState = Omit<SettingsChangedEvent, 'type'>;
export type AcpAccountView = NonNullable<SharedState['secrets']['acp']>[number];

type ServerCalls = {
  post<T>(p: string, b?: unknown): Promise<T>;
  put<T>(p: string, b?: unknown): Promise<T>;
};

/**
 * Sign an ACP agent in with an API key (spec/10 § Signing in): a new account,
 * or with `accountId` a new key on that account. The server checks the key
 * before it stores anything and answers with the summary, never the key.
 */
export async function acpSignIn(
  t: ServerCalls,
  args: { agentId: string; apiKey: string; accountId?: string; label?: string },
): Promise<SharedState> {
  const agent = encodeURIComponent(args.agentId);
  if (args.accountId !== undefined) {
    return t.put<SharedState>(
      `/api/accounts/acp/${agent}/${encodeURIComponent(args.accountId)}/key`,
      { apiKey: args.apiKey },
    );
  }
  return t.post<SharedState>(`/api/accounts/acp/${agent}`, {
    apiKey: args.apiKey,
    ...(args.label ? { label: args.label } : {}),
  });
}

/** Each ACP account on one line: agent, label, last four, state. */
export function acpAccountLines(list: readonly AcpAccountView[] | undefined): string[] {
  if (!list || list.length === 0) return ['  (no accounts)'];
  return list.map(
    (a) =>
      `  ${a.agentId}: ${a.label}${a.last4 ? ` · ends ${a.last4}` : ''}${a.state ? `  [${a.state.state}${'message' in a.state ? `: ${a.state.message}` : ''}]` : ''}  ${a.id}`,
  );
}

interface ChatGPTSignInStarted {
  signInId: string;
  userCode: string;
  url: string;
  intervalSeconds: number;
}
type ChatGPTSignInStatus =
  | { status: 'pending' }
  | { status: 'complete'; state: SharedState }
  | { status: 'failed'; error: string };

/**
 * Sign in to ChatGPT with a device code: print the code and address, approve on
 * any device, and wait until the server has the login (spec/10 § Signing in).
 * This is how a headless host's owner signs in.
 */
export async function chatgptDeviceSignIn(
  t: { get<T>(p: string): Promise<T>; post<T>(p: string, b?: unknown): Promise<T> },
  args: { accountId?: string; label?: string },
  say: (line: string) => void,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<SharedState> {
  const started = await t.post<ChatGPTSignInStarted>('/api/accounts/codex/signin', {
    ...(args.accountId ? { accountId: args.accountId } : {}),
    ...(args.label ? { label: args.label } : {}),
  });
  say(`Open ${started.url} on any device and enter the code ${started.userCode}`);
  for (;;) {
    await sleep(Math.max(1, started.intervalSeconds) * 1000);
    const res = await t.get<ChatGPTSignInStatus>(
      `/api/accounts/codex/signin/${encodeURIComponent(started.signInId)}`,
    );
    if (res.status === 'complete') return res.state;
    if (res.status === 'failed') throw new Error(res.error);
  }
}

const server = (opts: CommonOpts) => getTransport({ ...opts, remote: true });

/** One provider setting as `patch settings provider` shows it. */
export interface ProviderSettingRowView {
  provider: string;
  key: string;
  label: string;
  value: string;
  /** `chosen` (set in Patch) or `provider default` (the provider's own, untouched). */
  source: 'chosen' | 'provider default';
}

/** Every provider setting, chosen value or the provider's default, for one provider or all. */
export function providerSettingRows(
  settings: Record<string, unknown>,
  providerId?: string,
): ProviderSettingRowView[] {
  const chosen = (settings['providerSettings'] ?? {}) as Record<string, Record<string, number>>;
  return ownSettingsGroups(settings['acpAgents'] as never)
    .filter((g) => providerId === undefined || g.id === providerId)
    .flatMap((g) =>
      g.settings.map((s) => {
        const c = chosen[g.id]?.[s.key];
        return {
          provider: g.id,
          key: s.key,
          label: `${g.label} · ${s.label}`,
          value: describeOwnSetting(s, c ?? s.providerDefault),
          source: c !== undefined ? ('chosen' as const) : ('provider default' as const),
        };
      }),
    );
}

export function providerSettingLines(rows: readonly ProviderSettingRowView[]): string[] {
  if (rows.length === 0) return ['(no provider settings)'];
  return rows.map((r) => `${r.provider} ${r.key}: ${r.value}  (${r.source}) — ${r.label}`);
}

/** A typed value as the number Patch keeps: on/off for a switch, a whole number otherwise. */
export function parseOwnSettingValue(setting: OwnSetting, raw: string): number {
  const on = setting.kind === 'toggle' ? parseOnOff(raw) : undefined;
  const n = setting.kind === 'toggle' ? (on === undefined ? NaN : Number(on)) : Number(raw.trim());
  const problem = Number.isNaN(n)
    ? `${setting.label} is on or off`
    : invalidOwnSettingValue(setting, n);
  if (problem !== null) throw new Error(problem);
  return n;
}

/** The small-job models as typed: a JSON array, or a comma-separated list (set model first). */
export function parseModelList(raw: string): string[] {
  try {
    const v: unknown = JSON.parse(raw);
    if (Array.isArray(v)) return v.map(String);
  } catch {
    // not JSON: a comma-separated list
  }
  return raw.split(',').map((m) => m.trim());
}

/** For an on/off setting: true/false, on/off or yes/no (any case). Anything else is an error. */
export function parseBooleanValue(key: string, raw: string): boolean {
  const v = parseOnOff(raw);
  if (v === undefined)
    throw new Error(`${key} is on/off — got "${raw}" (use on, off, yes, no, true or false)`);
  return v;
}

const checked = <V>(v: Validation<V>): V => {
  if (!v.ok) throw new Error(v.message);
  return v.value;
};

function parseEntryValue(name: string, entry: CliEntry, raw: string, s: SharedSettings): unknown {
  switch (entry.kind) {
    case 'toggle':
      return parseBooleanValue(name, raw);
    case 'number':
      if (entry.off?.value === null && ['null', 'off'].includes(raw.trim().toLowerCase()))
        return null;
      return checked(validateNumber(entry, raw));
    case 'text':
      return checked(validateText(entry, raw));
    case 'time':
      return checked(validateTime(entry, raw));
    case 'model':
      return raw.trim();
    case 'list':
      return parseModelList(raw);
    case 'choice': {
      const options = choiceOptions(entry, s);
      const hit = options.find((o) => String(o.value).toLowerCase() === raw.trim().toLowerCase());
      if (hit === undefined) {
        throw new Error(
          `${name} is one of ${options.map((o) => o.value).join(', ')} — got "${raw}"`,
        );
      }
      return hit.value;
    }
  }
}

/** The patch that `patch settings set <key> <value>` sends, and the value as it will read. */
export function settingPatch(
  key: string,
  raw: string,
  current: SharedSettings,
): { patch: Partial<SharedSettings>; shown: string } {
  const entry = CLI_SETTINGS.get(key);
  if (entry === undefined) {
    throw new Error(`no setting "${key}" — \`patch settings set --help\` lists them`);
  }
  const patch = writePath(current, entry.path, parseEntryValue(key, entry, raw, current));
  const shown =
    entry.kind === 'list'
      ? parseModelList(raw).join(', ')
      : describeValue(entry, { ...current, ...patch });
  return { patch, shown: shown ?? raw };
}

function backendOf(name: string): ProviderBackendId {
  try {
    return providerDescriptor(providerByName(name)).backendId as ProviderBackendId;
  } catch {
    throw new Error(`no backend "${name}" (${PROVIDERS.map((p) => p.id).join(' or ')})`);
  }
}

/** The shared accounts in order, as `patch accounts` shows and `--json` returns them. */
type AccountsView = {
  strategy: SharedState['settings']['accountStrategy'];
  claude: SharedState['secrets']['claude'];
  codex: SharedState['secrets']['codex'];
};

const viewOf = (state: SharedState): AccountsView => ({
  strategy: state.settings.accountStrategy,
  claude: state.secrets.claude,
  codex: state.secrets.codex,
});

/**
 * List / reorder / set strategy for the shared accounts. On a host with a
 * running host this goes over the host's own socket — the host relays it to the
 * server on its existing link, so no separate login is needed. Anywhere else it
 * is REST with the paired credential. One path is chosen up front, never both.
 */
/** The host validates what it is sent and answers a backend or strategy it does not know with a 400. */
type HostBackendId = RouteInput<typeof accountsOrder>['params']['backendId'];
type HostStrategy = RouteInput<typeof accountsStrategy>['body']['strategy'];

const accountsApi = (opts: CommonOpts) => {
  const t = getTransport(opts);
  const uds = t.kind === 'uds';
  return {
    list: async (): Promise<AccountsView> =>
      uds
        ? ((await t.call(accountsList, {})) as AccountsView)
        : viewOf(await t.get<SharedState>('/api/settings/shared')),
    order: async (id: ProviderBackendId, accountIds: string[]): Promise<AccountsView> =>
      uds
        ? ((await t.call(accountsOrder, {
            params: { backendId: id as HostBackendId },
            body: { accountIds },
          })) as AccountsView)
        : viewOf(await t.put<SharedState>(`/api/accounts/${id}/order`, { accountIds })),
    strategy: async (id: ProviderBackendId, strategy: string): Promise<AccountsView> =>
      uds
        ? ((await t.call(accountsStrategy, {
            params: { backendId: id as HostBackendId },
            body: { strategy: strategy as HostStrategy },
          })) as AccountsView)
        : viewOf(await t.put<SharedState>(`/api/accounts/${id}/strategy`, { strategy })),
  };
};

/** `$18.42`, or `$100` for whole dollars. */
const usd = (n: number): string => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

/**
 * One backend's accounts as lines: those in the order numbered, then those
 * with auto off, unnumbered (spec/10 § Choosing an account). A Bedrock account
 * adds its host, profile, region and the month's estimated spend.
 */
export function accountLines(list: readonly LockableAccount[], now: number = Date.now()): string[] {
  if (list.length === 0) return ['  (no accounts)'];
  const ordered = [
    ...list.filter((a) => a.auto !== false),
    ...list.filter((a) => a.auto === false),
  ];
  const lines: string[] = [];
  let rank = 0;
  for (const a of ordered) {
    const inOrder = a.auto !== false;
    const bedrock = a.bedrock;
    const lead = inOrder ? `${++rank}.` : '-';
    const status = a.connected ? '' : bedrock ? '  [AWS sign-in expired]' : '  [not connected]';
    lines.push(
      `  ${lead} ${a.label}${bedrock ? ' (Bedrock)' : ''}${a.email ? ` <${a.email}>` : ''}${status}${inOrder ? '' : '  [auto off]'}  ${a.id}`,
    );
    const usage = usageLine(a, now);
    if (usage !== undefined) lines.push(`     ${usage}`);
    if (bedrock) {
      const runsIn = bedrock.regionPrefix === 'auto' ? '' : `, runs in ${bedrock.regionPrefix}`;
      lines.push(
        `     host ${bedrock.hostId} · profile ${bedrock.awsProfile} · region ${bedrock.awsRegion}${runsIn} · ${usd(bedrockSpentThisMonth(bedrock, now))} of ${usd(bedrock.monthlyCapUsd)} cap this month · estimated`,
      );
    }
  }
  return lines;
}

function printAccounts(view: AccountsView, backend: ProviderBackendId): void {
  const key = accountsKeyForBackend(backend);
  const strategy = view.strategy[key];
  emitText(`${providerDescriptor(providerByName(backend)).label} — strategy: ${strategy}`);
  for (const line of accountLines(view[key])) emitText(line);
}

/** A monthly cap in US dollars: a number above 0 (`100`, `$100`, `25.5`). */
export function parseCap(raw: string): number {
  const n = Number(raw.trim().replace(/^\$/, ''));
  if (raw.trim() === '' || !Number.isFinite(n) || n <= 0) {
    throw new Error(`--cap is a number of dollars above 0 — got "${raw}"`);
  }
  return n;
}

/** Where a Bedrock account's requests run (`--prefix`). */
export function parsePrefix(raw: string): BedrockRegionPrefix {
  const r = BedrockRegionPrefix.safeParse(raw.trim().toLowerCase());
  if (!r.success) {
    throw new Error(`--prefix is one of ${BedrockRegionPrefix.options.join(', ')} — got "${raw}"`);
  }
  return r.data;
}

/** The body of `POST /api/accounts/claude-code` for a Bedrock account (spec/10 § Signing in). */
export function bedrockAddBody(args: {
  label: string;
  hostId: string;
  profile: string;
  region: string;
  prefix?: string | undefined;
  cap: string;
  auto?: boolean | undefined;
}): { bedrock: Record<string, unknown> } {
  return {
    bedrock: {
      label: args.label,
      hostId: args.hostId,
      awsProfile: args.profile,
      awsRegion: args.region,
      regionPrefix: parsePrefix(args.prefix ?? 'auto'),
      monthlyCapUsd: parseCap(args.cap),
      auto: args.auto === true,
    },
  };
}

/** The body of `PATCH /api/accounts/<backend>/<id>` for `accounts set`: at least one change. */
export function accountEditBody(args: {
  auto?: string | undefined;
  label?: string | undefined;
  cap?: string | undefined;
  region?: string | undefined;
  prefix?: string | undefined;
}): Record<string, unknown> {
  const body = {
    ...(args.auto !== undefined ? { auto: parseBooleanValue('--auto', args.auto) } : {}),
    ...(args.label !== undefined ? { label: args.label } : {}),
    ...(args.cap !== undefined ? { monthlyCapUsd: parseCap(args.cap) } : {}),
    ...(args.region !== undefined ? { awsRegion: args.region } : {}),
    ...(args.prefix !== undefined ? { regionPrefix: parsePrefix(args.prefix) } : {}),
  };
  if (Object.keys(body).length === 0) {
    throw new Error('nothing to change — give --auto, --label, --cap, --region or --prefix');
  }
  return body;
}

export function registerSettingsCommands(program: Command): void {
  const settings = program
    .command('settings')
    .description('The shared settings every host runs on');

  settings
    .command('show', { isDefault: true })
    .description('Every shared setting, and which version each host runs')
    .option('--json', 'JSON output')
    .action(async (opts: CommonOpts) => {
      await run(opts, async () => {
        const state = await server(opts).get<SharedState>('/api/settings/shared');
        if (opts.json) {
          emitJson(state);
          return;
        }
        if (state.problem) emitText(`problem: ${state.problem}`);
        emitText(`version ${state.version}`);
        for (const [k, v] of Object.entries(state.settings))
          emitText(`  ${k}: ${JSON.stringify(v)}`);
        for (const h of state.hosts) {
          emitText(
            `host ${h.hostId}: ${h.error ? `could not apply — ${h.error}` : h.appliedVersion === state.version ? 'up to date' : `on ${h.appliedVersion ?? 'none'}`}`,
          );
        }
      });
    });

  settings
    .command('set <key> <value>')
    .description(`Change one shared setting (e.g. ${[...CLI_SETTINGS.keys()].join(', ')})`)
    .option('--json', 'JSON output')
    .action(async (key: string, value: string, opts: CommonOpts) => {
      await run(opts, async () => {
        const current = await server(opts).get<SharedState>('/api/settings/shared');
        const { patch, shown } = settingPatch(key, value, current.settings);
        const res = await server(opts).patch<unknown>('/api/settings', patch);
        if (opts.json) emitJson(res);
        else emitText(`${key}: ${shown}`);
      });
    });

  settings
    .command('claude-code [file]')
    .description(
      "The account's Claude Code settings.json: show it, or replace it from a file. Hosts lay its top-level keys over their own",
    )
    .option('--json', 'JSON output')
    .action(async (file: string | undefined, opts: CommonOpts) => {
      await run(opts, async () => {
        if (file === undefined) {
          const state = await server(opts).get<SharedState>('/api/settings/shared');
          const text = String(state.settings['claudeSettingsJson'] ?? '');
          if (opts.json) emitJson({ claudeSettingsJson: text });
          else emitText(text);
          return;
        }
        const res = await server(opts).patch<unknown>('/api/settings', {
          claudeSettingsJson: readFileSync(file, 'utf8'),
        });
        if (opts.json) emitJson(res);
        else emitText('claudeSettingsJson: replaced');
      });
    });

  // spec/10 § Provider settings: each provider's own settings, and each ACP
  // agent's, drawn from the one shared list.
  settings
    .command('provider [providerId]')
    .description(
      "Each provider's own settings (session retention and the like): the value and where it comes from",
    )
    .option('--json', 'JSON output')
    .action(async (providerId: string | undefined, opts: CommonOpts) => {
      await run(opts, async () => {
        const state = await server(opts).get<SharedState>('/api/settings/shared');
        const rows = providerSettingRows(state.settings, providerId);
        if (opts.json) emitJson(rows);
        else for (const line of providerSettingLines(rows)) emitText(line);
      });
    });

  settings
    .command('provider-set <providerId> <key> <value>')
    .description(
      "Set one of a provider's own settings on every host: a number (days, MB), or on/off for a switch",
    )
    .option('--json', 'JSON output')
    .action(async (providerId: string, key: string, value: string, opts: CommonOpts) => {
      await run(opts, async () => {
        const t = server(opts);
        const state = await t.get<SharedState>('/api/settings/shared');
        const group = ownSettingsGroups(state.settings.acpAgents as never).find(
          (g) => g.id === providerId,
        );
        if (!group) throw new Error(`no provider settings for ${providerId}`);
        const setting = group.settings.find((d) => d.key === key);
        if (!setting) throw new Error(`${group.label} has no setting ${key}`);
        const n = parseOwnSettingValue(setting, value);
        const current = (state.settings.providerSettings ?? {}) as Record<
          string,
          Record<string, number>
        >;
        const res = await t.patch<unknown>('/api/settings', {
          providerSettings: { ...current, [providerId]: { ...current[providerId], [key]: n } },
        });
        if (opts.json) emitJson(res);
        else emitText(`${group.label} · ${setting.label}: ${describeOwnSetting(setting, n)}`);
      });
    });

  const accounts = program
    .command('accounts')
    .description('The Claude and ChatGPT accounts every host draws from');

  accounts
    .command('list [backend]', { isDefault: true })
    .description('The shared accounts, in order, with the strategy')
    .option('--json', 'JSON output')
    .action(async (backend: string | undefined, opts: CommonOpts) => {
      await run(opts, async () => {
        const view = await accountsApi(opts).list();
        if (opts.json) {
          emitJson(view);
          return;
        }
        if (backend !== undefined) printAccounts(view, backendOf(backend));
        else {
          for (const p of PROVIDERS) printAccounts(view, p.backendId);
        }
      });
    });

  accounts
    .command('add <backend>')
    .description('Add a Claude account from a token, or a ChatGPT API key')
    .option('--token <t>', 'a `claude setup-token` token (claude); omit it to type or pipe it in')
    .option('--api-key <k>', 'an OpenAI API key (codex); omit it to type or pipe it in')
    .option('--label <l>', 'a name for it')
    .option('--json', 'JSON output')
    .action(
      async (
        backend: string,
        opts: CommonOpts & { token?: string; apiKey?: string; label?: string },
      ) => {
        await run(opts, async () => {
          const id = backendOf(backend);
          const body = {
            ...(opts.apiKey || (id === 'codex' && !opts.token)
              ? { apiKey: await secretFrom(opts.apiKey, 'API key') }
              : { token: await secretFrom(opts.token, 'token') }),
            ...(opts.label ? { label: opts.label } : {}),
          };
          const state = await server(opts).post<SharedState>(`/api/accounts/${id}`, body);
          if (opts.json) emitJson(state);
          else printAccounts(viewOf(state), id);
        });
      },
    );

  accounts
    .command('add-bedrock')
    .description(
      'Add a Claude on Amazon Bedrock account: an AWS profile on one host, checked there first',
    )
    .requiredOption('--host <h>', 'the host whose AWS profile it runs on (name or hostId prefix)')
    .requiredOption('--profile <p>', 'the AWS profile on that host')
    .requiredOption('--region <r>', 'the AWS region, e.g. eu-west-2')
    .requiredOption('--cap <usd>', 'the monthly spending cap in US dollars')
    .requiredOption('--label <l>', 'a name for it')
    .option('--prefix <p>', `where requests run: ${BedrockRegionPrefix.options.join(', ')}`, 'auto')
    .option('--auto', 'switch to it automatically (off unless given)')
    .option('--json', 'JSON output')
    .action(
      async (
        opts: CommonOpts & {
          host: string;
          profile: string;
          region: string;
          cap: string;
          label: string;
          prefix: string;
          auto?: boolean;
        },
      ) => {
        await run(opts, async () => {
          const body = bedrockAddBody({ ...opts, hostId: await resolveHost(opts) });
          const state = await server(opts).post<SharedState>('/api/accounts/claude-code', body);
          if (opts.json) emitJson(state);
          else printAccounts(viewOf(state), 'claude-code');
        });
      },
    );

  accounts
    .command('set <backend> <accountId>')
    .description(
      "Change an account: whether it is switched to automatically, its name, and a Bedrock account's cap, region and prefix",
    )
    .option('--auto <on|off>', 'switch to it automatically')
    .option('--label <l>', 'a new name')
    .option('--cap <usd>', 'Bedrock: the monthly spending cap in US dollars')
    .option('--region <r>', 'Bedrock: the AWS region')
    .option(
      '--prefix <p>',
      `Bedrock: where requests run (${BedrockRegionPrefix.options.join(', ')})`,
    )
    .option('--json', 'JSON output')
    .action(
      async (
        backend: string,
        accountId: string,
        opts: CommonOpts & {
          auto?: string;
          label?: string;
          cap?: string;
          region?: string;
          prefix?: string;
        },
      ) => {
        await run(opts, async () => {
          const id = backendOf(backend);
          const state = await server(opts).patch<SharedState>(
            `/api/accounts/${id}/${encodeURIComponent(accountId)}`,
            accountEditBody(opts),
          );
          if (opts.json) emitJson(state);
          else printAccounts(viewOf(state), id);
        });
      },
    );

  accounts
    .command('sign-in <backend>')
    .description(
      'Sign in to Claude (paste the code claude.ai shows) or ChatGPT (approve a device code on any device)',
    )
    .option('--account <id>', 'sign this account in again instead of adding one')
    .option('--label <l>', 'a name for it')
    .option('--json', 'JSON output')
    .action(async (backend: string, opts: CommonOpts & { account?: string; label?: string }) => {
      await run(opts, async () => {
        const id = backendOf(backend);
        const t = server(opts);
        const say = (line: string): void => {
          if (!opts.json) emitText(line);
        };
        let state: SharedState;
        if (id === 'codex') {
          state = await chatgptDeviceSignIn(
            t,
            {
              ...(opts.account ? { accountId: opts.account } : {}),
              ...(opts.label ? { label: opts.label } : {}),
            },
            say,
          );
        } else {
          const started = await t.post<{ signInId: string; url: string }>(
            '/api/accounts/claude-code/signin',
          );
          say(`Open ${started.url} in any browser, sign in, and paste the code it shows.`);
          const rl = createInterface({ input: process.stdin, output: process.stderr });
          const code = (await rl.question('Code: ')).trim();
          rl.close();
          state = await t.post<SharedState>('/api/accounts/claude-code/signin/complete', {
            signInId: started.signInId,
            code,
            ...(opts.account ? { accountId: opts.account } : {}),
            ...(opts.label ? { label: opts.label } : {}),
          });
        }
        if (opts.json) emitJson(state);
        else printAccounts(viewOf(state), id);
      });
    });

  accounts
    .command('connect <backend> <accountId>')
    .description("Replace an account's token")
    .option('--token <t>', 'the new token; omit it to type or pipe it in')
    .option('--json', 'JSON output')
    .action(async (backend: string, accountId: string, opts: CommonOpts & { token?: string }) => {
      await run(opts, async () => {
        emitJson(
          await server(opts).patch<unknown>(
            `/api/accounts/${backendOf(backend)}/${encodeURIComponent(accountId)}`,
            { token: await secretFrom(opts.token, 'token') },
          ),
        );
      });
    });

  accounts
    .command('disconnect <backend> <accountId>')
    .description('Take an account out of every host’s sequence (it stays listed)')
    .option('--yes', 'do it without asking')
    .option('--json', 'JSON output')
    .action(async (backend: string, accountId: string, opts: CommonOpts & { yes?: boolean }) => {
      await run(opts, async () => {
        await confirmed(opts, () => `Take ${accountId} out of use on every host?`);
        emitJson(
          await server(opts).post<unknown>(
            `/api/accounts/${backendOf(backend)}/${encodeURIComponent(accountId)}/disconnect`,
          ),
        );
      });
    });

  accounts
    .command('remove <backend> <accountId>')
    .description('Remove an account from every host')
    .option('--yes', 'do it without asking')
    .option('--json', 'JSON output')
    .action(async (backend: string, accountId: string, opts: CommonOpts & { yes?: boolean }) => {
      await run(opts, async () => {
        await confirmed(opts, () => `Remove ${accountId} from every host?`);
        emitJson(
          await server(opts).delete<unknown>(
            `/api/accounts/${backendOf(backend)}/${encodeURIComponent(accountId)}`,
          ),
        );
      });
    });

  accounts
    .command('order <backend> <accountIds...>')
    .description('Set the order: every account, each once, first to last')
    .option('--json', 'JSON output')
    .action(async (backend: string, accountIds: string[], opts: CommonOpts) => {
      await run(opts, async () => {
        const id = backendOf(backend);
        const view = await accountsApi(opts).order(id, accountIds);
        if (opts.json) emitJson(view);
        else printAccounts(view, id);
      });
    });

  accounts
    .command('strategy <backend> <strategy>')
    .description('How a turn picks its account: priority, round-robin, soonest-reset, least-used')
    .option('--json', 'JSON output')
    .action(async (backend: string, strategy: string, opts: CommonOpts) => {
      await run(opts, async () => {
        const id = backendOf(backend);
        const view = await accountsApi(opts).strategy(id, strategy);
        if (opts.json) emitJson(view);
        else printAccounts(view, id);
      });
    });

  // ACP agents' accounts (spec/10 § Signing in): an API key per account, held
  // by the server and sent to every host.
  const acp = accounts
    .command('acp')
    .description('ACP agents (Gemini CLI and others): their API-key accounts');

  acp
    .command('list', { isDefault: true })
    .description('Every ACP account: agent, label, last four characters and state')
    .option('--json', 'JSON output')
    .action(async (opts: CommonOpts) => {
      await run(opts, async () => {
        const state = await server(opts).get<SharedState>('/api/settings/shared');
        if (opts.json) emitJson(state.secrets.acp ?? []);
        else for (const line of acpAccountLines(state.secrets.acp)) emitText(line);
      });
    });

  acp
    .command('sign-in <agentId>')
    .description('Sign an ACP agent in with an API key (prompted for when --api-key is not given)')
    .option('--api-key <k>', 'the key; omit it to type it at a prompt')
    .option('--account <id>', 'give this account a new key instead of adding one')
    .option('--label <l>', 'a name for it')
    .option('--json', 'JSON output')
    .action(
      async (
        agentId: string,
        opts: CommonOpts & { apiKey?: string; account?: string; label?: string },
      ) => {
        await run(opts, async () => {
          const state = await acpSignIn(server(opts), {
            agentId,
            apiKey: await secretFrom(opts.apiKey, 'API key'),
            ...(opts.account ? { accountId: opts.account } : {}),
            ...(opts.label ? { label: opts.label } : {}),
          });
          if (opts.json) emitJson(state.secrets.acp ?? []);
          else for (const line of acpAccountLines(state.secrets.acp)) emitText(line);
        });
      },
    );

  acp
    .command('order <agentId> <accountIds...>')
    .description("Set one agent's account order: every account, each once, first to last")
    .option('--json', 'JSON output')
    .action(async (agentId: string, accountIds: string[], opts: CommonOpts) => {
      await run(opts, async () => {
        const state = await server(opts).put<SharedState>(
          `/api/accounts/acp/${encodeURIComponent(agentId)}/order`,
          { accountIds },
        );
        if (opts.json) emitJson(state.secrets.acp ?? []);
        else for (const line of acpAccountLines(state.secrets.acp)) emitText(line);
      });
    });

  acp
    .command('strategy <agentId> <strategy>')
    .description(
      "How a turn picks among one agent's accounts: priority, round-robin, soonest-reset, least-used",
    )
    .option('--json', 'JSON output')
    .action(async (agentId: string, strategy: string, opts: CommonOpts) => {
      await run(opts, async () => {
        const state = await server(opts).put<SharedState>(
          `/api/accounts/acp/${encodeURIComponent(agentId)}/strategy`,
          { strategy },
        );
        if (opts.json) emitJson(state.settings.accountStrategy);
        else
          emitText(
            `${agentId} strategy: ${state.settings.accountStrategy.acp?.[agentId] ?? 'priority'}`,
          );
      });
    });

  acp
    .command('remove <agentId> <accountId>')
    .description('Remove an ACP account from every host')
    .option('--yes', 'do it without asking')
    .option('--json', 'JSON output')
    .action(async (agentId: string, accountId: string, opts: CommonOpts & { yes?: boolean }) => {
      await run(opts, async () => {
        await confirmed(opts, () => `Remove ${accountId} from every host?`);
        const state = await server(opts).delete<SharedState>(
          `/api/accounts/acp/${encodeURIComponent(agentId)}/${encodeURIComponent(accountId)}`,
        );
        if (opts.json) emitJson(state.secrets.acp ?? []);
        else for (const line of acpAccountLines(state.secrets.acp)) emitText(line);
      });
    });

  const keys = program
    .command('keys')
    .description('The account’s provider keys, used by every host');

  keys
    .command('list', { isDefault: true })
    .description('Each key: set or not, and its last four characters')
    .option('--json', 'JSON output')
    .action(async (opts: CommonOpts) => {
      await run(opts, async () => {
        const state = await server(opts).get<SharedState>('/api/settings/shared');
        if (opts.json) {
          emitJson(state.secrets.providerKeys);
          return;
        }
        for (const k of state.secrets.providerKeys) {
          emitText(`${k.id}: ${k.set ? `set · ends ${k.last4 ?? '????'}` : 'not set'}`);
        }
      });
    });

  keys
    .command('set <keyId> [value]')
    .description('Set the account key, used by every host; omit the value to type or pipe it in')
    .option('--json', 'JSON output')
    .action(async (keyId: string, value: string | undefined, opts: CommonOpts) => {
      await run(opts, async () => {
        const res = await server(opts).put<unknown>(
          `/api/providers/keys/${encodeURIComponent(keyId)}`,
          { value: await secretFrom(value, 'key') },
        );
        if (opts.json) emitJson(res);
        else emitText(`${keyId}: set`);
      });
    });

  keys
    .command('revoke <keyId>')
    .description('Delete a key from every host')
    .option('--yes', 'do it without asking')
    .option('--json', 'JSON output')
    .action(async (keyId: string, opts: CommonOpts & { yes?: boolean }) => {
      await run(opts, async () => {
        await confirmed(opts, () => `Delete the ${keyId} key from every host?`);
        const res = await server(opts).delete<unknown>(
          `/api/providers/keys/${encodeURIComponent(keyId)}`,
        );
        if (opts.json) emitJson(res);
        else emitText(`${keyId}: revoked`);
      });
    });
}
