import { randomUUID } from 'node:crypto';
import {
  type AccountStrategy,
  type ClaudeCredential,
  type SharedClaudeAccount,
  type SharedCodexAccount,
  accountsKeyForBackend,
  isAnthropicApiKey,
  BACKGROUND_ACCOUNT_AUTO,
} from '@patch/wire';
import { validateClaudeOAuthToken } from '@patch/auth';
import { SettingsError, type BackendId, type ValidateOpenAIKey } from './types.js';
import { type SettingsStore } from './store.js';
import { update } from './update.js';

const validateOpenAIKeyDefault: ValidateOpenAIKey = async (key) => {
  try {
    const res = await fetch('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok
      ? { ok: true }
      : { ok: false, message: `OpenAI refused the key (HTTP ${res.status})` };
  } catch (err) {
    return {
      ok: false,
      message: `Could not reach OpenAI to check the key: ${(err as Error).message}`,
    };
  }
};

async function validatedClaude(
  store: SettingsStore,
  token: string,
): Promise<{ organizationId?: string }> {
  const result = await (store.opts.validateClaude ?? validateClaudeOAuthToken)(token);
  if (result.kind === 'rejected')
    throw new SettingsError(400, 'credential_rejected', result.message);
  if (result.kind === 'unreachable')
    throw new SettingsError(502, 'credential_unreachable', result.message);
  return result.organizationId ? { organizationId: result.organizationId } : {};
}

function claudeClash(
  store: SettingsStore,
  organizationId: string | undefined,
  exceptId?: string,
): SharedClaudeAccount | undefined {
  if (organizationId === undefined) return undefined;
  return store.secrets.claude.find(
    (a) => a.id !== exceptId && a.credential?.organizationId === organizationId,
  );
}

/** Add a Claude account from a pasted token (spec/10 § Backend credentials). */
export async function addClaude(
  store: SettingsStore,
  token: string,
  label?: string,
): Promise<SharedClaudeAccount> {
  return addClaudeCredential(store, { accessToken: token.trim() }, label);
}

async function addClaudeCredential(
  store: SettingsStore,
  credential: ClaudeCredential,
  label?: string,
): Promise<SharedClaudeAccount> {
  store.requireSecrets();
  const { organizationId } = await validatedClaude(store, credential.accessToken);
  const clash = claudeClash(store, organizationId);
  if (clash) {
    throw new SettingsError(
      409,
      'duplicate_account',
      `This token is the same Claude account as ${clash.label}`,
    );
  }
  const account: SharedClaudeAccount = {
    id: randomUUID(),
    label:
      label?.trim() ||
      credential.email ||
      (isAnthropicApiKey(credential.accessToken)
        ? 'Claude API (paid)'
        : // No email is available from a sign-in, so the first account is just
          // "Claude"; a number appears only once a second one needs telling apart.
          store.secrets.claude.length === 0
          ? 'Claude'
          : `Claude ${store.secrets.claude.length + 1}`),
    credential: { ...credential, ...(organizationId ? { organizationId } : {}) },
  };
  store.secrets.claude.push(account);
  store.commit({ secrets: true });
  return account;
}

export async function connectClaude(
  store: SettingsStore,
  accountId: string,
  token: string,
): Promise<void> {
  store.requireSecrets();
  const account = store.secrets.claude.find((a) => a.id === accountId);
  if (!account) throw new SettingsError(404, 'account_not_found', `No Claude account ${accountId}`);
  if (account.bedrock) {
    throw new SettingsError(
      400,
      'invalid_input',
      `${account.label} is an Amazon Bedrock account; it takes no token`,
    );
  }
  const { organizationId } = await validatedClaude(store, token.trim());
  const clash = claudeClash(store, organizationId, accountId);
  if (clash) {
    throw new SettingsError(
      409,
      'duplicate_account',
      `This token is the same Claude account as ${clash.label}`,
    );
  }
  account.credential = {
    accessToken: token.trim(),
    ...(organizationId ? { organizationId } : {}),
  };
  store.renewalErrors.delete(accountId);
  store.accountStates.credentialReplaced(accountId);
  store.commit({ secrets: true });
}

/** Add a Codex account with an OpenAI API key. */
export async function addCodexApiKey(
  store: SettingsStore,
  key: string,
  label?: string,
): Promise<SharedCodexAccount> {
  store.requireSecrets();
  const trimmed = key.trim();
  const check = await (store.opts.validateOpenAIKey ?? validateOpenAIKeyDefault)(trimmed);
  if (!check.ok) throw new SettingsError(400, 'credential_rejected', check.message);
  return addCodexAccount(
    store,
    {
      id: randomUUID(),
      label: label?.trim() || 'OpenAI API (paid)',
      kind: 'apiKey',
      authJson: JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: trimmed }),
    },
    'API key',
  );
}

/**
 * Store a ChatGPT login the server obtained itself (spec/10 § Signing in). A new
 * sign-in is a new account and cannot repeat one already connected; Sign in
 * again on a row replaces its credential and keeps its id, label and place.
 */
export function signInChatGPT(
  store: SettingsStore,
  login: { authJson: string; identity: string; email?: string },
  target: { accountId?: string; label?: string } = {},
): SharedCodexAccount {
  store.requireSecrets();
  const clash = store.secrets.codex.find(
    (a) => a.identity === login.identity && a.id !== target.accountId,
  );
  if (clash && clash.authJson !== null) {
    throw new SettingsError(
      409,
      'duplicate_account',
      `This login is the same ChatGPT account as ${clash.label}`,
    );
  }
  const row = target.accountId ? store.secrets.codex.find((a) => a.id === target.accountId) : clash;
  if (target.accountId && !row) {
    throw new SettingsError(404, 'account_not_found', `No codex account ${target.accountId}`);
  }
  if (row) {
    // A disconnected row for the same login is signed in again, not duplicated.
    row.kind = 'chatgpt';
    row.authJson = login.authJson;
    row.identity = login.identity;
    if (login.email) row.email = login.email;
    store.renewalErrors.delete(row.id);
    store.commit({ secrets: true });
    return row;
  }
  return addCodexAccount(
    store,
    {
      id: randomUUID(),
      label: target.label?.trim() || login.email || `ChatGPT ${store.secrets.codex.length + 1}`,
      kind: 'chatgpt',
      ...(login.email ? { email: login.email } : {}),
      identity: login.identity,
      authJson: login.authJson,
    },
    'device sign-in',
  );
}

export function addCodexAccount(
  store: SettingsStore,
  account: SharedCodexAccount,
  how: string,
): SharedCodexAccount {
  store.requireSecrets();
  const clash = store.secrets.codex.find(
    (a) => account.identity !== undefined && a.identity === account.identity,
  );
  if (clash) {
    Object.assign(clash, account, { id: clash.id, label: clash.label });
    store.renewalErrors.delete(clash.id);
    store.accountStates.credentialReplaced(clash.id);
    store.commit({ secrets: true });
    return clash;
  }
  const stored = store.secrets.codex.some((a) => a.id === account.id)
    ? { ...account, id: randomUUID() }
    : account;
  store.secrets.codex.push(stored);
  store.opts.logger?.info({ accountId: stored.id, how }, 'shared settings: Codex account added');
  store.commit({ secrets: true });
  return stored;
}

function list(
  store: SettingsStore,
  backendId: BackendId,
): (SharedClaudeAccount | SharedCodexAccount)[] {
  return store.secrets[accountsKeyForBackend(backendId)];
}

function find(
  store: SettingsStore,
  backendId: BackendId,
  accountId: string,
): SharedClaudeAccount | SharedCodexAccount {
  const account = list(store, backendId).find((a) => a.id === accountId);
  if (!account)
    throw new SettingsError(404, 'account_not_found', `No ${backendId} account ${accountId}`);
  return account;
}

export function disconnect(store: SettingsStore, backendId: BackendId, accountId: string): void {
  store.requireSecrets();
  const account = find(store, backendId, accountId);
  if ('bedrock' in account && account.bedrock) {
    throw new SettingsError(
      400,
      'invalid_input',
      `${account.label} signs in with AWS on its host; Patch holds no sign-in to forget`,
    );
  }
  if ('credential' in account) account.credential = null;
  else account.authJson = null;
  store.accountStates.credentialReplaced(accountId);
  store.commit({ secrets: true });
}

export function relabel(
  store: SettingsStore,
  backendId: BackendId,
  accountId: string,
  label: string,
): void {
  store.requireSecrets();
  if (!label.trim()) throw new SettingsError(400, 'invalid_input', 'A label cannot be empty');
  find(store, backendId, accountId).label = label.trim();
  store.commit({ secrets: true });
}

export function remove(store: SettingsStore, backendId: BackendId, accountId: string): void {
  store.requireSecrets();
  find(store, backendId, accountId);
  const key = accountsKeyForBackend(backendId);
  store.secrets[key] = store.secrets[key].filter((a) => a.id !== accountId) as never;
  store.renewalErrors.delete(accountId);
  store.bedrockSignedOut.delete(accountId);
  store.accountStates.forget(accountId);
  // Titles and status named this account: they choose for themselves again.
  if (store.settings.backgroundAccount === accountId) {
    store.settings = { ...store.settings, backgroundAccount: BACKGROUND_ACCOUNT_AUTO };
  }
  store.settings = {
    ...store.settings,
    folderAccounts: store.settings.folderAccounts.filter((r) => r.accountId !== accountId),
  };
  store.commit({ secrets: true });
}

/** The order IS the priority; it must name each account exactly once. */
export function order(store: SettingsStore, backendId: BackendId, accountIds: string[]): void {
  store.requireSecrets();
  const held = list(store, backendId).map((a) => a.id);
  const unknown = accountIds.filter((id) => !held.includes(id));
  const missing = held.filter((id) => !accountIds.includes(id));
  if (unknown.length || missing.length || new Set(accountIds).size !== accountIds.length) {
    throw new SettingsError(
      400,
      'invalid_order',
      `The order must name each account exactly once (holds: ${held.join(', ') || 'none'})`,
    );
  }
  const key = accountsKeyForBackend(backendId);
  const held$ = store.secrets[key] as { id: string }[];
  store.secrets[key] = accountIds.map((id) => held$.find((a) => a.id === id)!) as never;
  store.commit({ secrets: true });
}

/** Put an account in the order or take it out (spec/10 § Choosing an account), on any provider. */
export function setAuto(
  store: SettingsStore,
  backendId: BackendId,
  accountId: string,
  auto: boolean,
): void {
  store.requireSecrets();
  const account = find(store, backendId, accountId);
  if (auto === (account.auto ?? true)) return;
  account.auto = auto;
  const key = accountsKeyForBackend(backendId);
  store.secrets[key] = placeByAuto(
    store.secrets[key] as SharedClaudeAccount[],
    account as SharedClaudeAccount,
  ) as never;
  store.commit({ secrets: true });
}

export function setStrategy(
  store: SettingsStore,
  backendId: BackendId,
  strategy: AccountStrategy,
): void {
  const key = accountsKeyForBackend(backendId);
  update(store, { accountStrategy: { ...store.settings.accountStrategy, [key]: strategy } });
}

/** Every Claude account id, for checking a spawn's preferred account. */
export function accountIds(store: SettingsStore, backendId: BackendId): string[] {
  return list(store, backendId).map((a) => a.id);
}

/**
 * Keep accounts in the order first and those out of it after (spec/10 §
 * Choosing an account): one ticked goes last in the order, one unticked goes
 * after every account in it. `group` limits the move to the accounts that
 * share a list, which take the places that list's accounts held.
 */
export function placeByAuto<T extends { auto?: boolean | undefined }>(
  list: readonly T[],
  account: T,
  group: (a: T) => boolean = () => true,
): T[] {
  const rest = list.filter((a) => a !== account && group(a));
  const inOrder = rest.filter((a) => a.auto !== false);
  const outOfOrder = rest.filter((a) => a.auto === false);
  const placed =
    account.auto === false
      ? [...inOrder, ...outOfOrder, account]
      : [...inOrder, account, ...outOfOrder];
  let next = 0;
  return list.map((a) => (group(a) ? placed[next++]! : a));
}
