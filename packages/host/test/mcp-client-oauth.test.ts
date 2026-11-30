// A remote MCP server with no token secret uses the OAuth sign-in the server
// shared with this host; an expired one is an error, never an anonymous call.

import { afterEach, describe, expect, it } from 'vitest';
import type { HttpMcpServerConfig } from '@patch/wire';
import { mcpConnectionKey, mcpHttpHeaders, setMcpOAuthCredentials } from '../src/mcpClient.js';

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
  afterEach(() => setMcpOAuthCredentials({}));

  it('sends no credentials for a server nobody signed in to', () => {
    expect(mcpHttpHeaders(spec, () => undefined)).toEqual({});
  });

  it('sends the shared access token as a bearer token', () => {
    setMcpOAuthCredentials({ [spec.url]: cred });
    expect(mcpHttpHeaders(spec, () => undefined)).toEqual({ Authorization: 'Bearer at-1' });
  });

  it('fails loudly when the sign-in has expired', () => {
    setMcpOAuthCredentials({ [spec.url]: { ...cred, expiresAt: Date.now() - 1000 } });
    expect(() => mcpHttpHeaders(spec, () => undefined)).toThrow(/sign-in has expired/);
  });

  it('prefers an explicit token secret', () => {
    setMcpOAuthCredentials({ [spec.url]: cred });
    expect(mcpHttpHeaders({ ...spec, tokenSecret: 'T' }, () => 'pasted')).toEqual({
      Authorization: 'Bearer pasted',
    });
  });

  it('treats a renewed token as a new connection', () => {
    setMcpOAuthCredentials({ [spec.url]: cred });
    const before = mcpConnectionKey(spec);
    setMcpOAuthCredentials({ [spec.url]: { ...cred, accessToken: 'at-2' } });
    expect(mcpConnectionKey(spec)).not.toBe(before);
  });
});
