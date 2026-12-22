// What a host on protocol 21 is told about the account's credentials: which
// exist, never a value (spec/10 § Credentials on a host).

import { createHash } from 'node:crypto';
import { isAnthropicApiKey, type HeldCredentials, type SharedSecrets } from '@patch/wire';

/** Changes when the secret does, and says nothing about it: the secrets are long random strings. */
function rev(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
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
    ...(mcp.size > 0 ? { mcp: [...mcp].map(([url, c]) => ({ url, ...c })) } : {}),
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
