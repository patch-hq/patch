// OAuth sign-in for remote MCP servers (Settings → MCP), run by the server.
//
// A server like Granola has no bearer token to paste: it asks to be signed in
// to in a browser. The server does what Claude Code's own client does with the
// MCP SDK's helpers — discover the server's authorization server, register a
// client with it, send the person to sign in with PKCE, and swap the code that
// comes back for tokens. The redirect lands on this server's own callback, so
// it works from any surface and from a phone, and the result is one shared
// secret every host reads (`mcpOAuth`), not a sign-in per host. The server also
// renews the token, so a host never holds a refresh token it could race on.

import {
  discoverAuthorizationServerMetadata,
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationFull,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { McpOAuthCredential } from '@patch/wire';
import { publicFetch } from '@patch/wire/public-fetch';

/** A sign-in started and waiting for the person to come back from the browser. */
export interface McpOAuthPending {
  serverUrl: string;
  authorizationServerUrl: string;
  metadata?: AuthorizationServerMetadata;
  clientInformation: OAuthClientInformationFull;
  codeVerifier: string;
  redirectUrl: string;
}

/** The network calls, replaceable so tests need no real authorization server. */
export interface McpOAuthOps {
  begin(
    serverUrl: string,
    redirectUrl: string,
    state: string,
  ): Promise<{ authorizationUrl: string; pending: McpOAuthPending }>;
  finish(pending: McpOAuthPending, code: string): Promise<McpOAuthCredential>;
  renew(credential: McpOAuthCredential): Promise<McpOAuthCredential>;
}

function toCredential(
  authorizationServerUrl: string,
  client: { client_id: string; client_secret?: string | undefined },
  tokens: OAuthTokens,
  previous?: McpOAuthCredential,
  now: number = Date.now(),
): McpOAuthCredential {
  const refreshToken = tokens.refresh_token ?? previous?.refreshToken;
  return {
    authorizationServerUrl,
    clientId: client.client_id,
    ...(client.client_secret ? { clientSecret: client.client_secret } : {}),
    accessToken: tokens.access_token,
    ...(refreshToken ? { refreshToken } : {}),
    ...(tokens.expires_in !== undefined ? { expiresAt: now + tokens.expires_in * 1000 } : {}),
  };
}

export const realMcpOAuthOps: McpOAuthOps = {
  async begin(serverUrl, redirectUrl, state) {
    const info = await discoverOAuthServerInfo(serverUrl, { fetchFn: publicFetch });
    const metadata = info.authorizationServerMetadata;
    if (!metadata) {
      throw new Error(
        `${serverUrl} does not publish OAuth metadata, so it cannot be signed in to; use a token secret instead`,
      );
    }
    const clientInformation = await registerClient(info.authorizationServerUrl, {
      metadata,
      clientMetadata: {
        client_name: 'Patch',
        redirect_uris: [redirectUrl],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
      fetchFn: publicFetch,
    });
    const { authorizationUrl, codeVerifier } = await startAuthorization(
      info.authorizationServerUrl,
      {
        metadata,
        clientInformation,
        redirectUrl,
        state,
        ...(info.resourceMetadata?.scopes_supported?.length
          ? { scope: info.resourceMetadata.scopes_supported.join(' ') }
          : {}),
        resource: new URL(info.resourceMetadata?.resource ?? serverUrl),
      },
    );
    return {
      authorizationUrl: authorizationUrl.toString(),
      pending: {
        serverUrl,
        authorizationServerUrl: info.authorizationServerUrl,
        metadata,
        clientInformation,
        codeVerifier,
        redirectUrl,
      },
    };
  },

  async finish(p, code) {
    const tokens = await exchangeAuthorization(p.authorizationServerUrl, {
      ...(p.metadata ? { metadata: p.metadata } : {}),
      clientInformation: p.clientInformation,
      authorizationCode: code,
      codeVerifier: p.codeVerifier,
      redirectUri: p.redirectUrl,
      resource: new URL(p.serverUrl),
      fetchFn: publicFetch,
    });
    return toCredential(p.authorizationServerUrl, p.clientInformation, tokens);
  },

  async renew(c) {
    if (!c.refreshToken) throw new Error('no refresh token, so it cannot be renewed');
    const metadata = await discoverAuthorizationServerMetadata(c.authorizationServerUrl, {
      fetchFn: publicFetch,
    });
    const client = {
      client_id: c.clientId,
      ...(c.clientSecret ? { client_secret: c.clientSecret } : {}),
    };
    const tokens = await refreshAuthorization(c.authorizationServerUrl, {
      ...(metadata ? { metadata } : {}),
      clientInformation: client,
      refreshToken: c.refreshToken,
      fetchFn: publicFetch,
    });
    return toCredential(c.authorizationServerUrl, client, tokens, c);
  },
};
