// Requests to an address a caller named (@patch/wire/public-fetch), and the MCP sign-in that makes them: nobody can use
// the server to reach its own machine, its network or a metadata service.

import { EventEmitter } from 'node:events';
import type { RequestOptions } from 'node:https';
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { realMcpOAuthOps } from '../src/mcp-oauth.js';
import { isPrivateAddress, publicFetch } from '@patch/wire/public-fetch';

const names: Record<string, string[]> = {
  'mcp.example.com': ['93.184.216.34'],
  'inside.example.com': ['93.184.216.34', '10.0.0.7'],
};
vi.mock('node:dns/promises', () => ({
  lookup: async (host: string) =>
    (names[host] ?? [host]).map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
}));

/** What the network answers, in place of a connection. */
const requests =
  vi.fn<(url: string, options: RequestOptions, body: Buffer) => Promise<Response | Readable>>();
vi.mock('node:https', async (original) => ({
  ...(await original<typeof import('node:https')>()),
  request: (url: URL, options: RequestOptions) => {
    const req = new EventEmitter();
    const end = async (body: Buffer) => {
      const answer = await requests(String(url), options, body);
      const [res, statusCode, rawHeaders] =
        answer instanceof Response
          ? [
              Readable.from([Buffer.from(await answer.arrayBuffer())]),
              answer.status,
              [...answer.headers].flat(),
            ]
          : [answer, 200, []];
      req.emit('response', Object.assign(res, { statusCode, rawHeaders }));
    };
    return Object.assign(req, { end });
  },
}));
beforeEach(() => void requests.mockReset());
const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });

describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '192.168.0.5',
    '172.20.0.1',
    '100.101.1.1',
    '169.254.169.254',
    '0.0.0.0',
    '::1',
    'fe90::1',
    'fd00::1',
    '::ffff:10.0.0.1',
    '::ffff:7f00:1',
    '64:ff9b::a9fe:a9fe',
    '::127.0.0.1',
    '::ffff:0:7f00:1',
    'fec0::1',
    '2001:0:7f00:1::1',
    '2002:c0a8:101::1',
  ])('%s is private', (ip) => expect(isPrivateAddress(ip)).toBe(true));
  it.each(['8.8.8.8', '203.0.113.7', '172.32.0.1', '2606:4700:4700::1111'])('%s is public', (ip) =>
    expect(isPrivateAddress(ip)).toBe(false),
  );
});

describe('publicFetch', () => {
  it.each([
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://169.254.169.254/latest/meta-data',
    'https://inside.example.com/',
    'http://mcp.example.com/',
  ])('sends nothing to %s', async (url) => {
    await expect(publicFetch(url)).rejects.toThrow(/private network|not an https address/);
    expect(requests).not.toHaveBeenCalled();
  });

  it('connects to the address it checked, whatever the name says by then', async () => {
    requests.mockResolvedValueOnce(new Response('ok'));
    await publicFetch('https://mcp.example.com/a', {
      method: 'POST',
      headers: { 'x-a': '1' },
      body: new URLSearchParams({ code: 'c' }),
    });
    const [, options, body] = requests.mock.calls[0]!;
    expect(options).toMatchObject({
      method: 'POST',
      headers: {
        'x-a': '1',
        'content-type': expect.stringContaining('application/x-www-form-urlencoded'),
      },
    });
    expect(String(body)).toBe('code=c');
    const found = vi.fn();
    options.lookup!('mcp.example.com', { all: true }, found);
    options.lookup!('mcp.example.com', {}, found);
    expect(found.mock.calls).toEqual([
      [null, [{ address: '93.184.216.34', family: 4 }]],
      [null, '93.184.216.34', 4],
    ]);
  });

  it('follows a redirect only to another address it would fetch', async () => {
    requests.mockResolvedValueOnce(redirect('/moved')).mockResolvedValueOnce(new Response('ok'));
    expect(await (await publicFetch('https://mcp.example.com/a')).text()).toBe('ok');
    expect(requests.mock.calls[1]![0]).toBe('https://mcp.example.com/moved');

    requests.mockReset().mockResolvedValueOnce(redirect('https://169.254.169.254/'));
    await expect(publicFetch('https://mcp.example.com/a')).rejects.toThrow(/private network/);
    expect(requests).toHaveBeenCalledTimes(1);
  });

  it('gives up on a redirect loop, and never sends a body on to where it was redirected', async () => {
    requests.mockImplementation(async () => redirect('/again'));
    await expect(publicFetch('https://mcp.example.com/a')).rejects.toThrow(/more than 5/);
    requests.mockClear();
    await expect(
      publicFetch('https://mcp.example.com/token', { method: 'POST', body: 'code' }),
    ).rejects.toThrow(/POST with a redirect/);
    expect(requests).toHaveBeenCalledTimes(1);
  });
});

describe('an answer without end', () => {
  const MB = 1024 * 1024;

  it('is dropped once it is past the limit', async () => {
    let sent = 0;
    const endless = new Readable({
      read() {
        sent += MB;
        this.push(Buffer.alloc(MB));
      },
    });
    requests.mockResolvedValue(endless);
    await expect(publicFetch('https://mcp.example.com/a', {}, 3 * MB)).rejects.toThrow(
      'larger than 3 MB',
    );
    expect(endless.destroyed).toBe(true);
    expect(sent).toBeLessThan(8 * MB);
  });

  it('is not waited for: the request carries a time limit beside the caller’s own', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const own = new AbortController();
    requests.mockResolvedValue(new Response('ok'));
    await publicFetch('https://mcp.example.com/a', { signal: own.signal });
    expect(timeout).toHaveBeenCalledWith(30_000);
    const { signal } = requests.mock.calls[0]![1];
    expect(signal!.aborted).toBe(false);
    own.abort();
    expect(signal!.aborted).toBe(true);
  });
});

describe('signing in to an MCP server', () => {
  const begin = (url: string) => realMcpOAuthOps.begin(url, 'https://patch.example/cb', 's');

  it('does not fetch from a private address, and says why', async () => {
    await expect(begin('https://127.0.0.1:8443/mcp')).rejects.toThrow(/private network/);
    expect(requests).not.toHaveBeenCalled();
  });

  it('does not post to a private address the server’s own metadata names', async () => {
    requests.mockImplementation(async (url) =>
      url.includes('oauth-protected-resource')
        ? new Response(null, { status: 404 })
        : Response.json({
            issuer: 'https://mcp.example.com',
            authorization_endpoint: 'https://mcp.example.com/authorize',
            token_endpoint: 'https://mcp.example.com/token',
            registration_endpoint: 'https://10.0.0.7/admin',
            response_types_supported: ['code'],
            code_challenge_methods_supported: ['S256'],
          }),
    );
    await expect(begin('https://mcp.example.com/mcp')).rejects.toThrow(
      /10\.0\.0\.7.*private network/,
    );
    expect(requests.mock.calls.every(([url]) => url.startsWith('https://mcp.example.com/'))).toBe(
      true,
    );
  });

  it('does not renew against a private address', async () => {
    const held = {
      authorizationServerUrl: 'https://10.0.0.7',
      clientId: 'c',
      accessToken: 'a',
      refreshToken: 'r',
    };
    await expect(realMcpOAuthOps.renew(held)).rejects.toThrow(/private network/);
    expect(requests).not.toHaveBeenCalled();
  });
});
