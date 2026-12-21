import { type AccountStrategy, type BedrockRegionPrefix, type ProviderKeyId } from '@patch/wire';
import type { SharedState } from './types.js';
import { request } from '../request.js';

/** The backends whose accounts are shared settings. */
export type SharedBackendId = 'claude-code' | 'codex';

/** A Claude on Amazon Bedrock account as it is added (spec/10 § Signing in). */
export interface BedrockAccountFields {
  hostId: string;
  awsProfile: string;
  awsRegion: string;
  regionPrefix: BedrockRegionPrefix;
  monthlyCapUsd: number;
}

export interface BedrockAccountInput extends BedrockAccountFields {
  label: string;
  auto?: boolean;
}

export interface ChatGPTSignInStarted {
  signInId: string;
  userCode: string;
  url: string;
  intervalSeconds: number;
  expiresAt: number;
}

export type ChatGPTSignInStatus =
  | { status: 'pending'; warning?: string }
  | { status: 'complete'; state: SharedState }
  | { status: 'failed'; error: string; code: string };

export const accountsApi = {
  setProviderKey: (keyId: ProviderKeyId, value: string) =>
    request<SharedState>(`/api/providers/keys/${encodeURIComponent(keyId)}`, {
      method: 'PUT',
      body: { value },
    }),
  setAnthropicWorkspace: (workspaceId: string | null) =>
    request<SharedState>('/api/providers/keys/anthropic/workspace', {
      method: 'PUT',
      body: { workspaceId },
    }),
  revokeProviderKey: (keyId: ProviderKeyId) =>
    request<SharedState>(`/api/providers/keys/${encodeURIComponent(keyId)}`, {
      method: 'DELETE',
    }),
  // spec/10 § Signing in — an ACP agent's account: an API key, checked and stored by the server.
  addAcpAccount: (agentId: string, apiKey: string, label?: string) =>
    request<SharedState>(`/api/accounts/acp/${encodeURIComponent(agentId)}`, {
      method: 'POST',
      body: { apiKey, ...(label ? { label } : {}) },
    }),
  replaceAcpKey: (agentId: string, accountId: string, apiKey: string) =>
    request<SharedState>(
      `/api/accounts/acp/${encodeURIComponent(agentId)}/${encodeURIComponent(accountId)}/key`,
      { method: 'PUT', body: { apiKey } },
    ),
  orderAcpAccounts: (agentId: string, accountIds: string[]) =>
    request<SharedState>(`/api/accounts/acp/${encodeURIComponent(agentId)}/order`, {
      method: 'PUT',
      body: { accountIds },
    }),
  setAcpStrategy: (agentId: string, strategy: AccountStrategy) =>
    request<SharedState>(`/api/accounts/acp/${encodeURIComponent(agentId)}/strategy`, {
      method: 'PUT',
      body: { strategy },
    }),
  updateAcpAccount: (
    agentId: string,
    accountId: string,
    body: { label?: string; auto?: boolean },
  ) =>
    request<SharedState>(
      `/api/accounts/acp/${encodeURIComponent(agentId)}/${encodeURIComponent(accountId)}`,
      { method: 'PATCH', body },
    ),
  removeAcpAccount: (agentId: string, accountId: string) =>
    request<SharedState>(
      `/api/accounts/acp/${encodeURIComponent(agentId)}/${encodeURIComponent(accountId)}`,
      { method: 'DELETE' },
    ),
  // spec/02 § Provider adapters — a model endpoint's key, write-only.
  setEndpointKey: (endpointId: string, value: string) =>
    request<SharedState>(`/api/providers/endpoints/${encodeURIComponent(endpointId)}/key`, {
      method: 'PUT',
      body: { value },
    }),
  revokeEndpointKey: (endpointId: string) =>
    request<SharedState>(`/api/providers/endpoints/${encodeURIComponent(endpointId)}/key`, {
      method: 'DELETE',
    }),
  addAccount: (
    backendId: SharedBackendId,
    body: { token?: string; apiKey?: string; label?: string; bedrock?: BedrockAccountInput },
  ) =>
    request<SharedState>(`/api/accounts/${encodeURIComponent(backendId)}`, {
      method: 'POST',
      body,
    }),
  /** Start signing in to Claude in the browser (spec/10 § Signing in to Claude). */
  claudeSignInStart: (body: { label?: string; accountId?: string } = {}) =>
    request<{ signInId: string; url: string; mode: 'loopback' | 'code' }>(
      '/api/accounts/claude-code/signin',
      { method: 'POST', body },
    ),
  /** A loopback sign-in finishes by itself on the server; this says whether it has. */
  claudeSignInStatus: (signInId: string) =>
    request<{ status: 'waiting' } | { status: 'done' } | { status: 'failed'; message: string }>(
      `/api/accounts/claude-code/signin/${encodeURIComponent(signInId)}`,
    ),
  claudeSignInCancel: (signInId: string) =>
    request<void>(`/api/accounts/claude-code/signin/${encodeURIComponent(signInId)}`, {
      method: 'DELETE',
    }),
  /** Finish it with the code claude.ai showed; `accountId` signs that row in again. */
  claudeSignInComplete: (body: {
    signInId: string;
    code: string;
    label?: string;
    accountId?: string;
  }) => request<SharedState>('/api/accounts/claude-code/signin/complete', { method: 'POST', body }),
  /** Start a ChatGPT device sign-in; the server holds the code (spec/10 § Signing in). */
  chatgptSignInStart: (body: { accountId?: string; label?: string } = {}) =>
    request<ChatGPTSignInStarted>('/api/accounts/codex/signin', { method: 'POST', body }),
  /** One look at whether the code has been approved. */
  chatgptSignInStatus: (signInId: string) =>
    request<ChatGPTSignInStatus>(`/api/accounts/codex/signin/${encodeURIComponent(signInId)}`),
  /** Start signing in to a remote MCP server by OAuth; the person finishes in their browser. */
  mcpOAuthStart: (url: string) =>
    request<{ signInId: string; url: string }>('/api/mcp-oauth/start', {
      method: 'POST',
      body: { url },
    }),
  mcpOAuthStatus: (signInId: string) =>
    request<{ status: 'waiting' | 'done' } | { status: 'failed'; message: string }>(
      `/api/mcp-oauth/status/${encodeURIComponent(signInId)}`,
    ),
  mcpOAuthSignOut: (url: string) =>
    request<SharedState>(`/api/mcp-oauth?url=${encodeURIComponent(url)}`, { method: 'DELETE' }),
  /** Save the bearer token of a remote MCP server; write-only, shared by every host. */
  setMcpToken: (url: string, value: string) =>
    request<SharedState>('/api/mcp-token', { method: 'PUT', body: { url, value } }),
  clearMcpToken: (url: string) =>
    request<SharedState>(`/api/mcp-token?url=${encodeURIComponent(url)}`, { method: 'DELETE' }),
  chatgptSignInCancel: (signInId: string) =>
    request<{ ok: true }>(`/api/accounts/codex/signin/${encodeURIComponent(signInId)}`, {
      method: 'DELETE',
    }),
  updateAccount: (
    backendId: SharedBackendId,
    accountId: string,
    body: {
      token?: string;
      label?: string;
      /** In the order or not (spec/10 § Choosing an account). */
      auto?: boolean;
    } & Partial<BedrockAccountFields>,
  ) =>
    request<SharedState>(
      `/api/accounts/${encodeURIComponent(backendId)}/${encodeURIComponent(accountId)}`,
      {
        method: 'PATCH',
        body,
      },
    ),
  removeAccount: (backendId: SharedBackendId, accountId: string) =>
    request<SharedState>(
      `/api/accounts/${encodeURIComponent(backendId)}/${encodeURIComponent(accountId)}`,
      {
        method: 'DELETE',
      },
    ),
  orderAccounts: (backendId: SharedBackendId, accountIds: string[]) =>
    request<SharedState>(`/api/accounts/${encodeURIComponent(backendId)}/order`, {
      method: 'PUT',
      body: { accountIds },
    }),
  setAccountStrategy: (backendId: SharedBackendId, strategy: AccountStrategy) =>
    request<SharedState>(`/api/accounts/${encodeURIComponent(backendId)}/strategy`, {
      method: 'PUT',
      body: { strategy },
    }),
};
