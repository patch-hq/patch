import { refreshClaudeOAuth } from '@patch/auth';
import type { SharedSecrets } from '@patch/wire';

export function tokenExpiry(token: string): number | undefined {
  try {
    const exp = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()).exp;
    return typeof exp === 'number' ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

/** True when a ChatGPT account's stored auth.json parses as a JSON object. */
export function validAuthJson(authJson: string): boolean {
  try {
    const parsed: unknown = JSON.parse(authJson);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/**
 * Only the server keeps rotating credentials. Hosts get access tokens.
 * A ChatGPT account whose authJson is unusable is left out and reported to
 * `onBadAccount`, so one bad account never stops the snapshot for the rest.
 */
export function hostSecrets(
  secrets: SharedSecrets,
  onBadAccount?: (account: { id: string; label: string }) => void,
): SharedSecrets {
  const copy = structuredClone(secrets);
  for (const a of copy.claude) if (a.credential) delete a.credential.refreshToken;
  for (const c of Object.values(copy.mcpOAuth ?? {})) {
    delete c.refreshToken;
    delete c.clientSecret;
  }
  copy.codex = copy.codex.filter((a) => {
    if (a.kind !== 'chatgpt' || !a.authJson) return true;
    if (!validAuthJson(a.authJson)) {
      onBadAccount?.(a);
      return false;
    }
    const auth = JSON.parse(a.authJson);
    if (auth.tokens) delete auth.tokens.refresh_token;
    auth.auth_mode = 'chatgptAuthTokens';
    a.authJson = JSON.stringify(auth);
    return true;
  });
  return copy;
}

export async function refreshOpenAI(authJson: string): Promise<string> {
  const auth = JSON.parse(authJson);
  if (!auth.tokens?.refresh_token) throw new Error('ChatGPT needs a new sign-in');
  // OpenAI Codex rust-v0.154.0 login/src/auth/manager.rs.
  const response = await fetch('https://auth.openai.com/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'refresh_token',
      client_id: 'app_EMoamEEZ73f0CkXaXp7hrann',
      refresh_token: auth.tokens.refresh_token,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok)
    throw new Error(
      `ChatGPT sign-in could not be renewed (HTTP ${response.status}). Sign in again in Settings.`,
    );
  const next = (await response.json()) as Record<string, unknown>;
  if (typeof next.access_token !== 'string')
    throw new Error('OpenAI refresh response has no access token');
  for (const key of ['access_token', 'refresh_token', 'id_token']) {
    if (typeof next[key] === 'string') auth.tokens[key] = next[key];
  }
  auth.last_refresh = new Date().toISOString();
  return JSON.stringify(auth);
}

export const refreshClaude = (token: string) =>
  refreshClaudeOAuth(token, {
    fetchImpl: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(20_000) }),
  });
