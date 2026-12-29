// What a host on protocol 21 is told about the account's credentials: which
// exist, never a value (spec/10 § Credentials on a host).

import { createHash } from 'node:crypto';
import {
  isAnthropicApiKey,
  type HeldCredentials,
  type McpServerConfig,
  type SettingsChangedEvent,
  type SharedSecrets,
  type SharedSettings,
} from '@patch/wire';
import { SettingsError } from './types.js';

/** Changes when the secret does, and says nothing about it: the secrets are long random strings. */
function rev(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/** How a host names a server's address when asking for its credential: an address can hold one. */
export function urlDigest(url: string): string {
  return createHash('sha256').update(url).digest('hex');
}

/**
 * The MCP list as a host on protocol 21 is sent it. A definition's command,
 * arguments, environment and address can all carry secrets, so each is replaced
 * by a mark that changes when the definition or its credential does; the host
 * asks for the real one by name (`mcpServer`) as it uses it.
 */
export function heldMcpServers(
  servers: readonly McpServerConfig[],
  secrets: SharedSecrets,
): McpServerConfig[] {
  return servers.map((s) => {
    const { name, enabled, voice, voiceOff } = s;
    const shared = { name, enabled, voice, voiceOff };
    if ('command' in s) {
      return { ...shared, command: `held:${rev(JSON.stringify(s))}`, args: [], env: {} };
    }
    const credential = secrets.mcpTokens?.[s.url] ?? secrets.mcpOAuth?.[s.url]?.accessToken;
    return { ...shared, url: `https://held.invalid/${rev(JSON.stringify([s, credential]))}` };
  });
}

/**
 * The shared Claude Code settings as a host on protocol 21 is sent them, and the
 * `env` block held back: it can hold secrets, and the host would write it to disk.
 * `apiKeyHelper` and hooks stay in the text (spec/10 § Credentials on a host).
 */
export function splitClaudeEnv(text: string): { text: string; env?: string } {
  if (text.trim() === '') return { text };
  const { env, ...rest } = JSON.parse(text) as Record<string, unknown>;
  if (env === undefined) return { text };
  return { text: JSON.stringify(rest, null, 2), env: JSON.stringify(env) };
}

/** Whether a definition is one `heldMcpServers` marked, its command or address held back. */
const isMarked = (s: McpServerConfig): boolean =>
  'command' in s ? s.command.startsWith('held:') : s.url.startsWith('https://held.invalid/');

type WithSecrets = Partial<Pick<SharedSettings, 'harnessMcpServers' | 'claudeSettingsJson'>>;

/**
 * A change as it is stored, with what its writer was not shown put back: a marked definition is the stored one of
 * that name, switched as the change says, and Claude Code's `env` stays unless the text has one. An app a person
 * drives (`shownAll`) sees the `env`, so leaving it out removes it.
 */
export function withHeldBack(
  change: WithSecrets,
  stored: SharedSettings,
  { shownAll }: { shownAll: boolean },
): WithSecrets {
  const { harnessMcpServers: servers, claudeSettingsJson: text } = change;
  const { env } = splitClaudeEnv(stored.claudeSettingsJson);
  const keepsEnv =
    text !== undefined && !shownAll && env !== undefined && splitClaudeEnv(text).env === undefined;
  return {
    ...(servers && {
      harnessMcpServers: servers.map((s) => {
        if (!isMarked(s)) return s;
        const known = stored.harnessMcpServers.find((k) => k.name === s.name);
        if (known) return { ...known, enabled: s.enabled, voice: s.voice, voiceOff: s.voiceOff };
        throw new SettingsError(
          400,
          'invalid_input',
          `${s.name} has no command or address: give its whole definition to rename it`,
        );
      }),
    }),
    ...(text !== undefined && {
      claudeSettingsJson: keepsEnv
        ? JSON.stringify({ ...JSON.parse(text || '{}'), env: JSON.parse(env) }, null, 2)
        : text,
    }),
  };
}

/** What names a held-back `env` in `held`. */
export function claudeEnvHeld(env: string | undefined): Pick<HeldCredentials, 'claudeEnv'> {
  return env === undefined ? {} : { claudeEnv: { rev: rev(env) } };
}

export function heldCredentials(secrets: SharedSecrets): HeldCredentials {
  const mcp = new Map<string, { rev: string; token: boolean }>();
  for (const [url, c] of Object.entries(secrets.mcpOAuth ?? {}))
    mcp.set(url, { rev: rev(c.accessToken), token: false });
  // A saved token outranks a sign-in for the same server, as the grant does.
  for (const [url, token] of Object.entries(secrets.mcpTokens ?? {}))
    mcp.set(url, { rev: rev(token), token: true });
  return {
    claude: secrets.claude.map((a) => ({
      id: a.id,
      label: a.label,
      connected: a.credential !== null,
      apiKey: isAnthropicApiKey(a.credential?.accessToken ?? ''),
      ...(a.credential?.organizationId ? { organizationId: a.credential.organizationId } : {}),
      ...(a.credential?.email ? { email: a.credential.email } : {}),
      ...(a.credential ? { rev: rev(a.credential.accessToken) } : {}),
      ...(a.auto !== undefined ? { auto: a.auto } : {}),
      ...(a.bedrock ? { bedrock: a.bedrock } : {}),
    })),
    codex: secrets.codex.map((a) => ({
      id: a.id,
      label: a.label,
      kind: a.kind,
      ...(a.email ? { email: a.email } : {}),
      ...(a.identity ? { identity: a.identity } : {}),
      connected: a.authJson !== null,
      // A renewed access token is the same login; only signing in again changes what a host must know.
      ...(a.authJson !== null ? { rev: rev(codexSignInOf(a.authJson)) } : {}),
      ...(a.auto !== undefined ? { auto: a.auto } : {}),
    })),
    ...(secrets.acp
      ? {
          acp: secrets.acp.map((a) => ({
            id: a.id,
            agentId: a.agentId,
            label: a.label,
            rev: rev(a.apiKey),
            ...(a.auto !== undefined ? { auto: a.auto } : {}),
          })),
        }
      : {}),
    providerKeys: Object.entries(secrets.providerKeys).map(([id, v]) => ({ id, rev: rev(v) })),
    ...(secrets.anthropicWorkspaceId ? { anthropicWorkspaceId: secrets.anthropicWorkspaceId } : {}),
    ...(secrets.endpointKeys
      ? {
          endpointKeys: Object.entries(secrets.endpointKeys).map(([id, v]) => ({
            id,
            rev: rev(v),
          })),
        }
      : {}),
    ...(mcp.size > 0
      ? { mcp: [...mcp].map(([url, c]) => ({ urlDigest: urlDigest(url), ...c })) }
      : {}),
  };
}

/**
 * The shared settings as a host or its agent reads them over the API: what the
 * snapshot would tell it and no more. The account summary names MCP sign-ins by
 * address, so each address is replaced by the mark its definition carries.
 */
export function heldSettingsView(
  event: SettingsChangedEvent,
  secrets: SharedSecrets,
): SettingsChangedEvent {
  const { settings } = event;
  const marks = heldMcpServers(settings.harnessMcpServers, secrets);
  const mark = (url: string): string => {
    const at = settings.harnessMcpServers.findIndex((s) => 'url' in s && s.url === url);
    const held = marks[at];
    return held && 'url' in held ? held.url : `https://held.invalid/${rev(url)}`;
  };
  const { mcpOAuth, mcpTokens } = event.secrets;
  return {
    ...event,
    settings: {
      ...settings,
      claudeSettingsJson: splitClaudeEnv(settings.claudeSettingsJson).text,
      harnessMcpServers: marks,
    },
    secrets: {
      ...event.secrets,
      ...(mcpOAuth
        ? {
            mcpOAuth: mcpOAuth.map((c) => ({
              ...c,
              url: mark(c.url),
              // A provider's error can quote the address.
              ...(c.error ? { error: 'The sign-in failed: see Settings for why' } : {}),
            })),
          }
        : {}),
      ...(mcpTokens ? { mcpTokens: mcpTokens.map(mark) } : {}),
    },
  };
}

/** The part of a ChatGPT `auth.json` that only a new sign-in changes. */
function codexSignInOf(authJson: string): string {
  try {
    const auth = JSON.parse(authJson) as {
      OPENAI_API_KEY?: string;
      tokens?: { account_id?: string };
    };
    return auth.OPENAI_API_KEY ?? auth.tokens?.account_id ?? '';
  } catch {
    return authJson;
  }
}
