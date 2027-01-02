import { isAnthropicApiKey, type BedrockRegionPrefix } from '@patch/wire';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { asChat } from '../../launchEnv.js';
import { MCP_CONNECT_WAIT_MS } from '../../mcpSupervisor.js';
// Type-only import — erased at runtime, so it does NOT trigger the heavy lazy
// SDK load (the package is still imported dynamically in the real backend).
import type { SettingSource } from '@anthropic-ai/claude-agent-sdk';
import { SdkRunOptions } from '../../sdkBackend.js';

/**
 * How long a tool call of Patch's may take: as long as the longest a CLI honours, because a request for a
 * person's leave never expires and the agent stays paused on it. It is `setTimeout`'s own ceiling (2^31-1 ms,
 * 24.8 days): past it a timer fires at once. Claude Code honoured it, and Codex honoured it and more, when
 * each was asked for a silent call (spec/02 § Asking a person).
 */
export const MCP_TOOL_TIMEOUT_MS = 2_147_483_647;

/**
 * A server a chat gets beside `patch`: a stdio child of its own, or (once the
 * host shares it, `sharedMcp.ts`) the URL of the host's one shared copy.
 */
export type ExtraMcpServer =
  | { name: string; command: string; args: string[]; env: Record<string, string> }
  | { name: string; url: string; headers?: Record<string, string> };

type StdioMcpServerConfig =
  | { type: 'stdio'; command: string; args: string[]; env: Record<string, string> }
  | { type: 'http'; url: string; headers?: Record<string, string> };

const IDLE_COMPACT_NEVER_TOKENS = 1_000_000_000;

/**
 * The bearer token a keyless model endpoint is sent. Keyless endpoints ignore
 * it; its job is to stop Claude Code reaching for a stored Claude login.
 */
export const ENDPOINT_NO_KEY = 'no-key';

/** Where a Bedrock account runs: its AWS profile on this host (spec/10 § Backend credentials). */
export interface BedrockRun {
  /** The Patch account, so its spend is reported against it. */
  accountId: string;
  awsProfile: string;
  awsRegion: string;
  regionPrefix: BedrockRegionPrefix;
}

/**
 * Credentials a Bedrock run must not inherit from the host's own environment:
 * any of them would be used instead of the profile the account names.
 */
export const BEDROCK_STRIPPED_ENV = [
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'AWS_BEARER_TOKEN_BEDROCK',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
] as const;

/**
 * Variables that would point Claude Code at a cloud provider other than the one
 * a run chose, or at a Bedrock endpoint or auth Patch did not set. A
 * subscription, API-key or endpoint run strips them, so it cannot quietly run
 * on the host's own AWS; a Bedrock run strips them before
 * setting its own (spec/10 § Backend credentials).
 */
export const CLOUD_PROVIDER_ENV = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_BEDROCK_MANTLE_BASE_URL',
] as const;

/**
 * Bedrock settings a run that is not on Bedrock never sees. With the switches
 * in CLOUD_PROVIDER_ENV gone Claude Code does not use AWS at all, so the host's
 * own AWS profile, region and credentials stay in the environment: the agent's
 * shell keeps working with the `aws` CLI as it did before.
 */
function isBedrockEnv(name: string): boolean {
  return name === 'AWS_BEARER_TOKEN_BEDROCK' || name.startsWith('ANTHROPIC_BEDROCK_');
}

/** What Claude Code is told to run on Bedrock with this profile. */
export function bedrockSdkEnv(run: BedrockRun): Record<string, string> {
  return {
    CLAUDE_CODE_USE_BEDROCK: '1',
    AWS_PROFILE: run.awsProfile,
    AWS_REGION: run.awsRegion,
    // `auto` leaves the cross-region prefix to Claude Code, which derives it from the region.
    ...(run.regionPrefix !== 'auto' ? { ANTHROPIC_BEDROCK_REGION_PREFIX: run.regionPrefix } : {}),
    // A model the account cannot reach is an error, not a quiet move to another model.
    CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: '1',
  };
}

/**
 * Variables a Bedrock run needs absent. Patch strips them from the process
 * environment, but a Claude Code settings file's `env` block would put them
 * back, and an empty value is not reliably "unset" to Claude Code and the AWS
 * SDK, so a settings file that sets one refuses the run (`sdkFlagSettings`).
 */
const BEDROCK_ABSENT_ENV = [
  'AWS_BEARER_TOKEN_BEDROCK',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_BEDROCK_MANTLE_BASE_URL',
] as const;

/**
 * Where Claude Code is told to run, as values for the settings flag layer.
 * Claude Code applies each settings file's `env` over the process environment,
 * so a `CLAUDE_CODE_USE_BEDROCK` or `AWS_PROFILE` in `~/.claude/settings.json`
 * or a project's settings would beat what `buildSdkEnv` set. The flag layer
 * outranks every settings file, so Patch's choice is restated there, with an
 * explicit off for every switch a run does not use.
 */
export function cloudSettingsEnv(opts: Pick<SdkRunOptions, 'bedrock'>): Record<string, string> {
  const off = {
    CLAUDE_CODE_USE_BEDROCK: '0',
    CLAUDE_CODE_USE_VERTEX: '0',
    CLAUDE_CODE_USE_MANTLE: '0',
    CLAUDE_CODE_SKIP_BEDROCK_AUTH: '0',
  };
  return opts.bedrock === undefined ? off : { ...off, ...bedrockSdkEnv(opts.bedrock) };
}

type SettingsSources = Pick<SdkRunOptions, 'settingSources' | 'inferenceProfile'>;

/** The settings layers Claude Code loads for this run: the bare profiles load none (`inferenceProfileOptions`). */
function sourcesOf(opts: SettingsSources): readonly SettingSource[] {
  return opts.inferenceProfile !== undefined
    ? []
    : (opts.settingSources ?? ['user', 'project', 'local']);
}

export function loadsUserSettings(opts: SettingsSources): boolean {
  return sourcesOf(opts).includes('user');
}

/** The settings files Claude Code loads for this run, with their `env` blocks. */
function loadedSettingsEnv(
  opts: Pick<SdkRunOptions, 'cwd' | 'configDir' | 'settingSources' | 'inferenceProfile'>,
): { path: string; env: Record<string, unknown> }[] {
  const sources = sourcesOf(opts);
  const configDir =
    opts.configDir ?? process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude');
  const paths: string[] = [];
  if (sources.includes('user')) paths.push(join(configDir, 'settings.json'));
  if (sources.includes('project')) paths.push(join(opts.cwd, '.claude', 'settings.json'));
  if (sources.includes('local')) paths.push(join(opts.cwd, '.claude', 'settings.local.json'));
  const found: { path: string; env: Record<string, unknown> }[] = [];
  for (const path of paths) {
    if (!existsSync(path)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      // Claude Code does not load a file it cannot parse either.
      continue;
    }
    const env = (parsed as { env?: unknown } | null)?.env;
    if (typeof env === 'object' && env !== null) {
      found.push({ path, env: env as Record<string, unknown> });
    }
  }
  return found;
}

/**
 * The SDK's `settings` (flag layer) for a run: Patch's cloud choice
 * (`cloudSettingsEnv`) and the chat's memory setting. A Bedrock run whose
 * loaded settings files set a variable it needs absent is refused, naming the
 * file and the variable (spec/10 § Backend credentials).
 */
export function sdkFlagSettings(
  opts: Pick<
    SdkRunOptions,
    | 'bedrock'
    | 'cwd'
    | 'configDir'
    | 'settingSources'
    | 'inferenceProfile'
    | 'memoryEnabled'
    | 'memory'
  >,
): { env: Record<string, string>; autoMemoryEnabled?: boolean; autoMemoryDirectory?: string } {
  const env = cloudSettingsEnv(opts);
  if (opts.bedrock !== undefined) {
    const absent: string[] = [...BEDROCK_ABSENT_ENV];
    if (opts.bedrock.regionPrefix === 'auto') absent.push('ANTHROPIC_BEDROCK_REGION_PREFIX');
    for (const file of loadedSettingsEnv(opts)) {
      const name = absent.find((n) => file.env[n] !== undefined);
      if (name !== undefined) {
        throw new Error(
          `${file.path} sets ${name} in its env, which would override the Amazon Bedrock account's AWS profile. Remove it from that file to run on this account.`,
        );
      }
    }
  }
  return {
    env,
    ...(opts.memoryEnabled !== undefined ? { autoMemoryEnabled: opts.memoryEnabled } : {}),
    ...(opts.memory !== undefined ? { autoMemoryDirectory: opts.memory.dir } : {}),
  };
}

/** The SDK options for a resolved credential: a token or a Bedrock profile, and the account it is of. */
export function sdkCredential(auth: {
  accessToken: string;
  bedrock?: BedrockRun | undefined;
  accountId?: string | undefined;
}): Pick<SdkRunOptions, 'oauthAccessToken' | 'bedrock' | 'accountId'> {
  return {
    ...(auth.accountId !== undefined ? { accountId: auth.accountId } : {}),
    ...(auth.bedrock !== undefined
      ? { oauthAccessToken: '', bedrock: auth.bedrock }
      : { oauthAccessToken: auth.accessToken }),
  };
}

/**
 * SDK env (OAuth, never an API key per spec/10) + the stdio MCP servers this
 * chat gets: `patch` (this host's own tools) always and first, then
 * `opts.extraMcpServers` in list order — the caller (`chatRunner.ts`) has
 * already merged Claude Code's servers that Settings shows and has on
 * (`claudeMcp/`) ahead of the host's enabled Settings → MCP list, so this
 * function does not distinguish the two. Everything is gated on
 * `opts.mcpServer` — unset for callers (tests, mock backends) that don't want
 * the patch tools server either. The wire schema reserves `patch`, so no entry
 * can shadow it.
 */
export function buildSdkEnv(opts: SdkRunOptions): {
  env: Record<string, string | undefined>;
  mcpServers: Record<string, StdioMcpServerConfig> | undefined;
} {
  // The account's shared settings `env` (`claudeAccountEnv.ts`) goes first: what
  // this function sets or strips below is not the account's to override.
  const env: Record<string, string | undefined> = { ...process.env, ...opts.accountEnv };
  // The account's own credential decides: an Anthropic API key account runs on
  // that key, a sign-in account on its token. Whatever the host's own
  // environment holds never reaches the SDK (spec/10 § Backend credentials).
  delete env['ANTHROPIC_API_KEY'];
  delete env['CLAUDE_CODE_OAUTH_TOKEN'];
  for (const name of CLOUD_PROVIDER_ENV) delete env[name];
  if (!opts.bedrock) {
    // Not a Bedrock run: no Bedrock setting of the host's own reaches Claude Code.
    for (const name of Object.keys(env)) if (isBedrockEnv(name)) delete env[name];
  }
  if (opts.bedrock) {
    if (opts.modelEndpoint || opts.oauthAccessToken !== '') {
      throw new Error(
        'buildSdkEnv: a Bedrock run carries no Claude credential and no model endpoint',
      );
    }
    for (const name of BEDROCK_STRIPPED_ENV) delete env[name];
    // `auto` means Claude Code derives the prefix: not one the host happens to have set.
    delete env['ANTHROPIC_BEDROCK_REGION_PREFIX'];
    Object.assign(env, bedrockSdkEnv(opts.bedrock));
  } else if (opts.modelEndpoint) {
    // A model endpoint: the endpoint's key, sent as a bearer token, and no
    // Claude credential at all — nor any token of the host's own.
    env['ANTHROPIC_BASE_URL'] = opts.modelEndpoint.baseUrl;
    // Always set, even for an endpoint with no key (a local LiteLLM): with no
    // token in its environment Claude Code falls back to a login stored on the
    // machine and would send that Claude credential to the endpoint.
    env['ANTHROPIC_AUTH_TOKEN'] = opts.modelEndpoint.key ?? ENDPOINT_NO_KEY;
  } else if (isAnthropicApiKey(opts.oauthAccessToken))
    env['ANTHROPIC_API_KEY'] = opts.oauthAccessToken;
  else env['CLAUDE_CODE_OAUTH_TOKEN'] = opts.oauthAccessToken;
  if (opts.configDir !== undefined) env['CLAUDE_CONFIG_DIR'] = opts.configDir;
  // An unattended agent must not reach the 1Password desktop app: with the
  // integration on, every `op` call raises a macOS "would like to access data
  // from other apps" prompt, blamed on the host. Off, `op` fails fast (service
  // account tokens, which need no desktop app, are unaffected).
  env['OP_BIOMETRIC_UNLOCK_ENABLED'] = 'false';
  if (opts.repoPlugin !== undefined) env['CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD'] = '1';
  // The chat's own shell commands learn which chat they are in (e.g. `pad
  // publish` sends the user's edits back here). Only this run's id: never one
  // inherited from whatever launched the host.
  delete env['PATCH_CHAT_ID'];
  if (opts.chatId !== undefined) env['PATCH_CHAT_ID'] = opts.chatId;
  // Claude Code starts its MCP servers with its own environment, which is how
  // the patch tools server gets the token.
  Object.assign(env, asChat(opts.chatToken));
  // Turn off the SDK's own auto-backgrounding of a foreground Bash/MCP-tool
  // call that runs past its own idle threshold, as well as the explicit
  // `run_in_background` flag. This is the harness silently converting an
  // already-running foreground command to a background one partway through —
  // proven live (2026-09-18): an ordinary foreground `Bash` call with no
  // backgrounding flag at all ran past ~2 minutes and was auto-backgrounded,
  // then died the exact same way — orphaned, "no completion record" — when
  // this turn's process ended. Same root cause (backgroundTaskStats.ts: a
  // process the host never gets a real pid for). Disabling it means a command either finishes in the
  // foreground or the turn's own timeout/kill handles it loudly — never a
  // silent handoff to bookkeeping that dies with this process.
  env['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'] = '1';
  env['CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND'] = '1';
  // Claude Code compacts a 200K+ conversation left idle ~54 minutes ("idle
  // compaction", on by default) so the next message skips a cold cache. A Patch
  // chat is idle between turns by nature, so a 540k chat was squashed to 34k
  // with most of its window unused. There is no env switch for it, only a
  // minimum size, so set that above any real window. Window-fill auto-compaction
  // is untouched. Sleep-compact is opt-in; never inherit it from the host.
  env['CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS'] = String(IDLE_COMPACT_NEVER_TOKENS);
  delete env['CLAUDE_CODE_SLEEP_COMPACT'];
  delete env['CLAUDE_CODE_SLEEP_COMPACT_AFTER_MS'];
  // Claude Code leaves its to-do list off for recent models. Patch keeps the chat's goal from it
  // (spec/04 § Goals), and reads the tool that writes the list whole, not the one-task-a-call set.
  env['CLAUDE_CODE_ENABLE_TODO_TOOLS'] = '1';
  env['CLAUDE_CODE_ENABLE_TASKS'] = '0';
  env['MCP_TIMEOUT'] ??= String(MCP_CONNECT_WAIT_MS);
  // patch_browser_handoff blocks on a person, up to its 3600s cap; a call that
  // outlives Claude Code's per-call limit is reported to the agent as a failure
  // while the hand-off carries on in the host.
  env['MCP_TOOL_TIMEOUT'] ??= String(MCP_TOOL_TIMEOUT_MS);
  // Its separate limit on a call that says nothing, five minutes unless set.
  env['CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT'] ??= String(MCP_TOOL_TIMEOUT_MS);
  const mcpServers = opts.mcpServer
    ? {
        ...(opts.patchMcpOff
          ? {}
          : {
              patch: {
                type: 'stdio' as const,
                command: opts.mcpServer.command,
                args: opts.mcpServer.args,
                env: opts.mcpServer.env,
              },
            }),
        ...Object.fromEntries(
          (opts.extraMcpServers ?? []).map((s) => [
            s.name,
            'url' in s
              ? {
                  type: 'http' as const,
                  url: s.url,
                  ...(s.headers ? { headers: s.headers } : {}),
                }
              : { type: 'stdio' as const, command: s.command, args: s.args, env: s.env },
          ]),
        ),
      }
    : undefined;
  return { env, mcpServers };
}
