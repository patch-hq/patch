import {
  ANTHROPIC_WORKSPACE_ID,
  PROVIDER_KEY_MIN_LENGTH,
  ProviderKeyId,
  type McpOAuthCredential,
} from '@patch/wire';
import { SettingsError } from './types.js';
import { type SettingsStore } from './store.js';

/** Save the bearer token of the MCP server at `url`, replacing one. */
export function setMcpToken(store: SettingsStore, url: string, token: string): void {
  store.requireSecrets();
  const trimmed = token.trim();
  if (trimmed === '' || /\s/.test(trimmed)) {
    throw new SettingsError(400, 'invalid_value', 'A token has no whitespace and is not empty');
  }
  store.secrets.mcpTokens = { ...store.secrets.mcpTokens, [url]: trimmed };
  store.commit({ secrets: true });
}

export function revokeMcpToken(store: SettingsStore, url: string): void {
  store.requireSecrets();
  if (store.secrets.mcpTokens?.[url] === undefined) {
    throw new SettingsError(404, 'not_set', 'That server has no token saved');
  }
  const { [url]: _gone, ...rest } = store.secrets.mcpTokens;
  if (Object.keys(rest).length === 0) delete store.secrets.mcpTokens;
  else store.secrets.mcpTokens = rest;
  store.commit({ secrets: true });
}

/** Save the OAuth sign-in for an MCP server URL; every host reads it. */
export function setMcpOAuth(
  store: SettingsStore,
  url: string,
  credential: McpOAuthCredential,
): void {
  store.requireSecrets();
  store.secrets.mcpOAuth = { ...store.secrets.mcpOAuth, [url]: credential };
  store.mcpOAuthErrors.delete(url);
  store.commit({ secrets: true });
}

export function revokeMcpOAuth(store: SettingsStore, url: string): void {
  store.requireSecrets();
  if (!store.secrets.mcpOAuth?.[url]) {
    throw new SettingsError(404, 'not_set', `Not signed in to ${url}`);
  }
  const { [url]: _gone, ...rest } = store.secrets.mcpOAuth;
  void _gone;
  if (Object.keys(rest).length === 0) delete store.secrets.mcpOAuth;
  else store.secrets.mcpOAuth = rest;
  store.mcpOAuthErrors.delete(url);
  store.commit({ secrets: true });
}

export function setProviderKey(store: SettingsStore, id: ProviderKeyId, value: string): void {
  store.requireSecrets();
  const trimmed = value.trim();
  if (trimmed.length < PROVIDER_KEY_MIN_LENGTH || /\s/.test(trimmed)) {
    throw new SettingsError(
      400,
      'invalid_value',
      `A key must be at least ${PROVIDER_KEY_MIN_LENGTH} characters with no whitespace`,
    );
  }
  store.secrets.providerKeys[id] = trimmed;
  store.keyChecks.delete(id);
  store.commit({ secrets: true });
}

export function revokeProviderKey(store: SettingsStore, id: ProviderKeyId): void {
  store.requireSecrets();
  if (!store.secrets.providerKeys[id]) {
    throw new SettingsError(404, 'not_set', `No ${id} key is set from Settings`);
  }
  delete store.secrets.providerKeys[id];
  if (id === 'anthropic') delete store.secrets.anthropicWorkspaceId;
  store.keyChecks.delete(id);
  store.commit({ secrets: true });
}

/**
 * Set (or clear, with null) the Anthropic workspace an organisation-level
 * key's requests are made in. A key created inside a workspace needs none.
 */
export function setAnthropicWorkspace(store: SettingsStore, workspaceId: string | null): void {
  store.requireSecrets();
  if (!store.secrets.providerKeys.anthropic) {
    throw new SettingsError(404, 'not_set', 'No anthropic key is set from Settings');
  }
  if (workspaceId === null) {
    delete store.secrets.anthropicWorkspaceId;
  } else {
    const trimmed = workspaceId.trim();
    if (!ANTHROPIC_WORKSPACE_ID.test(trimmed)) {
      throw new SettingsError(
        400,
        'invalid_value',
        'A workspace ID starts with wrkspc_ (Claude Console → Settings → Workspaces)',
      );
    }
    store.secrets.anthropicWorkspaceId = trimmed;
  }
  store.keyChecks.delete('anthropic');
  store.commit({ secrets: true });
}

/** The saved endpoint keys for these endpoint ids, or undefined when nothing would be dropped. */
export function endpointKeysFor(
  store: SettingsStore,
  ids: string[],
): Record<string, string> | undefined {
  const held = store.secrets.endpointKeys ?? {};
  const kept = Object.fromEntries(Object.entries(held).filter(([id]) => ids.includes(id)));
  return Object.keys(kept).length === Object.keys(held).length ? undefined : kept;
}

/** Absent rather than empty, so a snapshot with no endpoint keys is unchanged for older hosts. */
export function replaceEndpointKeys(store: SettingsStore, keys: Record<string, string>): void {
  if (Object.keys(keys).length === 0) delete store.secrets.endpointKeys;
  else store.secrets.endpointKeys = keys;
}

/** Save the key a model endpoint is called with (spec/02 § Provider adapters). */
export function setEndpointKey(store: SettingsStore, endpointId: string, value: string): void {
  store.requireSecrets();
  if (!(store.settings.modelEndpoints ?? []).some((e) => e.id === endpointId)) {
    throw new SettingsError(404, 'unknown_endpoint', `No model endpoint ${endpointId}`);
  }
  const trimmed = value.trim();
  if (trimmed === '' || /\s/.test(trimmed)) {
    throw new SettingsError(400, 'invalid_value', 'A key has no whitespace');
  }
  replaceEndpointKeys(store, { ...store.secrets.endpointKeys, [endpointId]: trimmed });
  store.commit({ secrets: true });
}

export function revokeEndpointKey(store: SettingsStore, endpointId: string): void {
  store.requireSecrets();
  if (!store.secrets.endpointKeys?.[endpointId]) {
    throw new SettingsError(404, 'not_set', `No key is saved for ${endpointId}`);
  }
  const { [endpointId]: _gone, ...rest } = store.secrets.endpointKeys;
  void _gone;
  replaceEndpointKeys(store, rest);
  store.commit({ secrets: true });
}
