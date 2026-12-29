// The way out of a restricted run's throwaway tab (spec/02 § Browser — Restricted runs): the public internet and
// nothing on this computer or its network. That a real Chromium goes through it is in browser-agent.test.ts.

import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { startPublicProxy } from '../src/publicProxy.js';

// The only address a test may connect to is this computer's, so one name is taken to be public.
vi.mock('@patch/wire/public-fetch', async (importOriginal) => {
  const real = await importOriginal<typeof import('@patch/wire/public-fetch')>();
  return {
    ...real,
    publicAddressOf: async (url: URL) =>
      url.hostname === 'public.example' ? '127.0.0.1' : real.publicAddressOf(url),
  };
});

const reached: string[] = [];
let site: Server;
let proxy: Awaited<ReturnType<typeof startPublicProxy>>;
let port: number;
beforeAll(async () => {
  site = createServer((req, res) => {
    reached.push(`${req.method} ${req.url}`);
    res.end('hello');
  });
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
  port = (site.address() as AddressInfo).port;
  proxy = await startPublicProxy();
});
afterAll(() => {
  site.close();
  proxy.server.close();
});

const ask = (method: string, path: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(proxy.address, { method, path, agent: false });
    req.on('connect', (res, socket) => {
      socket.destroy();
      resolve({ status: res.statusCode!, body: '' });
    });
    req.on('response', async (res) => {
      let body = '';
      for await (const chunk of res) body += String(chunk);
      resolve({ status: res.statusCode!, body });
    });
    req.on('error', reject);
    req.end();
  });

it('passes a public site through', async () => {
  expect(await ask('GET', `http://public.example:${port}/a?b=1`)).toEqual({
    status: 200,
    body: 'hello',
  });
  expect((await ask('CONNECT', `public.example:${port}`)).status).toBe(200);
  expect(reached).toEqual(['GET /a?b=1']);
});

it.each(['127.0.0.1', '[::1]', '10.0.0.7', '169.254.169.254', 'localhost'])(
  'refuses %s, to a page and to a tunnel',
  async (host) => {
    reached.length = 0;
    expect(await ask('GET', `http://${host}:${port}/`)).toMatchObject({
      status: 502,
      body: expect.stringContaining('private network'),
    });
    expect((await ask('CONNECT', `${host}:${port}`)).status).toBe(502);
    expect(reached).toEqual([]);
  },
);
