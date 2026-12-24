// A remote MCP server uses the account's token for its address, else the OAuth
// sign-in the server shared with this host; an expired sign-in is an error, never
// an anonymous call.

import { afterEach, describe, expect, it } from 'vitest';
import type { HttpMcpServerConfig } from '@patch/wire';
import { mcpConnectionKey, mcpHttpHeaders } from '../src/mcpClient.js';
import { setMcpOAuthCredentials, setMcpTokens } from './helpers/mcpCredentials.js';

const spec: HttpMcpServerConfig = {
  name: 'granola',
  url: 'https://mcp.example.com/mcp',
  enabled: true,
  voice: true,
  voiceOff: [],
};
const cred = {
  authorizationServerUrl: 'https://auth.example.com',
  clientId: 'c1',
  accessToken: 'at-1',
};

describe('mcpHttpHeaders with a shared OAuth sign-in', () => {
  afterEach(() => {
    setMcpOAuthCredentials({});
    setMcpTokens({});
  });

  it('sends no credentials for a server nobody signed in to', async () => {
    expect(await mcpHttpHeaders(spec)).toEqual({});
  });

  it('sends the shared access token as a bearer token', async () => {
    setMcpOAuthCredentials({ [spec.url]: cred });
    expect(await mcpHttpHeaders(spec)).toEqual({ Authorization: 'Bearer at-1' });
  });

  it('fails loudly when the sign-in has expired', async () => {
    setMcpOAuthCredentials({ [spec.url]: { ...cred, expiresAt: Date.now() - 1000 } });
    await expect(mcpHttpHeaders(spec)).rejects.toThrow(/sign-in has expired/);
  });

  it("prefers the account's token for the address", async () => {
    setMcpOAuthCredentials({ [spec.url]: cred });
    setMcpTokens({ [spec.url]: 'pasted' });
    expect(await mcpHttpHeaders(spec)).toEqual({ Authorization: 'Bearer pasted' });
  });

  it('treats a changed token as a new connection', () => {
    setMcpTokens({ [spec.url]: 'one' });
    const before = mcpConnectionKey(spec);
    setMcpTokens({ [spec.url]: 'two' });
    expect(mcpConnectionKey(spec)).not.toBe(before);
  });

  it('treats a renewed token as a new connection', () => {
    setMcpOAuthCredentials({ [spec.url]: cred });
    const before = mcpConnectionKey(spec);
    setMcpOAuthCredentials({ [spec.url]: { ...cred, accessToken: 'at-2' } });
    expect(mcpConnectionKey(spec)).not.toBe(before);
  });
});
