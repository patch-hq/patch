// Signing in to a remote MCP server by OAuth (Settings → MCP): the server runs
// the sign-in, the browser returns to its callback, and the tokens become one
// shared secret that is never shown to a surface.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { McpOAuthCredential } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { PLAIN_PAGE_CSP } from '../src/http/page-policy.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import type { McpOAuthOps } from '../src/mcp-oauth.js';

const SERVER = 'https://mcp.example.com/mcp';

describe('MCP OAuth sign-in routes', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-mcp-oauth-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function makeApp(ops: Partial<McpOAuthOps> = {}) {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(4));
    const data = mkdtempSync(join(dir, 'data-'));
    const registry = Registry.load(data);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-d', surfaceKind: 'desktop', label: 'd', issuedAt: 1 });
    const token = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-d',
      surfaceKind: 'desktop',
      label: 'd',
    });
    const mcpOAuth: McpOAuthOps = {
      begin: async (serverUrl, redirectUrl, state) => ({
        authorizationUrl: `https://auth.example.com/authorize?state=${state}&redirect=${encodeURIComponent(redirectUrl)}`,
        pending: {
          serverUrl,
          authorizationServerUrl: 'https://auth.example.com',
          clientInformation: { client_id: 'c1', redirect_uris: [redirectUrl] },
          codeVerifier: 'v',
          redirectUrl,
        },
      }),
      finish: async (_p, code): Promise<McpOAuthCredential> => {
        if (code === 'bad') throw new Error('the authorization server refused the code');
        return {
          authorizationServerUrl: 'https://auth.example.com',
          clientId: 'c1',
          accessToken: 'secret-access-token',
          refreshToken: 'secret-refresh-token',
        };
      },
      renew: async (c) => c,
      ...ops,
    };
    const built = await buildAll({
      logger: false,
      registry,
      dataDir: data,
      hostLink: new InProcessHostLink(),
      mcpOAuth,
      jobsWatch: false,
      gcalSubscriptions: false,
    });
    const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown, auth = true) =>
      built.app.inject({
        method,
        url,
        headers: auth ? { authorization: `Bearer ${token}` } : {},
        ...(payload === undefined ? {} : { payload }),
      });
    const summary = async () => {
      const res = await call('GET', '/api/settings');
      const body = res.json() as { shared?: { secrets?: { mcpOAuth?: unknown } } };
      return { raw: res.body, mcpOAuth: body.shared?.secrets?.mcpOAuth };
    };
    return { built, call, summary };
  }

  it('signs in through the callback and holds the tokens as a shared secret, never shown', async () => {
    const { built, call, summary } = await makeApp();
    try {
      const start = await call('POST', '/api/mcp-oauth/start', { url: SERVER });
      expect(start.statusCode, start.body).toBe(200);
      const { signInId, url } = start.json() as { signInId: string; url: string };
      expect(decodeURIComponent(url)).toContain('/api/mcp-oauth/callback');
      expect((await call('GET', `/api/mcp-oauth/status/${signInId}`)).json()).toEqual({
        status: 'waiting',
      });

      // The browser comes back with no Patch login, only the state.
      const back = await call(
        'GET',
        `/api/mcp-oauth/callback?code=ok&state=${signInId}`,
        undefined,
        false,
      );
      expect(back.statusCode).toBe(200);
      expect(back.body).toContain('Signed in');
      // On the app's origin, and it can show words the other server chose.
      expect(back.headers).toMatchObject({ 'content-security-policy': PLAIN_PAGE_CSP });

      expect((await call('GET', `/api/mcp-oauth/status/${signInId}`)).json()).toEqual({
        status: 'done',
      });
      const held = await summary();
      expect(held.mcpOAuth).toEqual([{ url: SERVER }]);
      expect(held.raw).not.toContain('secret-access-token');
    } finally {
      await built.app.close();
    }
  });

  it('says why a sign-in failed instead of reporting success', async () => {
    const { built, call, summary } = await makeApp();
    try {
      const { signInId } = (await call('POST', '/api/mcp-oauth/start', { url: SERVER })).json() as {
        signInId: string;
      };
      await call('GET', `/api/mcp-oauth/callback?code=bad&state=${signInId}`, undefined, false);
      expect((await call('GET', `/api/mcp-oauth/status/${signInId}`)).json()).toEqual({
        status: 'failed',
        message: 'the authorization server refused the code',
      });
      expect((await summary()).mcpOAuth).toBeUndefined();
    } finally {
      await built.app.close();
    }
  });

  it('refuses a callback it did not start and an unauthenticated start', async () => {
    const { built, call } = await makeApp();
    try {
      const stray = await call(
        'GET',
        '/api/mcp-oauth/callback?code=ok&state=nope',
        undefined,
        false,
      );
      expect(stray.statusCode).toBe(410);
      const anon = await call('POST', '/api/mcp-oauth/start', { url: SERVER }, false);
      expect(anon.statusCode).toBe(401);
    } finally {
      await built.app.close();
    }
  });

  it('reports a server that cannot be signed in to', async () => {
    const { built, call } = await makeApp({
      begin: async () => {
        throw new Error('no OAuth metadata');
      },
    });
    try {
      const res = await call('POST', '/api/mcp-oauth/start', { url: SERVER });
      expect(res.statusCode).toBe(502);
      expect(res.json()).toMatchObject({ message: 'no OAuth metadata' });
    } finally {
      await built.app.close();
    }
  });

  it('signs out', async () => {
    const { built, call, summary } = await makeApp();
    try {
      const { signInId } = (await call('POST', '/api/mcp-oauth/start', { url: SERVER })).json() as {
        signInId: string;
      };
      await call('GET', `/api/mcp-oauth/callback?code=ok&state=${signInId}`, undefined, false);
      const out = await call('DELETE', `/api/mcp-oauth?url=${encodeURIComponent(SERVER)}`);
      expect(out.statusCode, out.body).toBe(200);
      expect((await summary()).mcpOAuth).toBeUndefined();
      const again = await call('DELETE', `/api/mcp-oauth?url=${encodeURIComponent(SERVER)}`);
      expect(again.statusCode).toBe(404);
    } finally {
      await built.app.close();
    }
  });
});
