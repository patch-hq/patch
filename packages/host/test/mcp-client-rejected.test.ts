// A remote MCP server that answers 401 or 403 has refused the credential. It is
// told so once, and not asked again until the token or sign-in changes.

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpMcpServerConfig } from '@patch/wire';
import {
  connectMcpClient,
  forgetMcpRejections,
  setMcpOAuthCredentials,
  setMcpRejectionListener,
  setMcpTokens,
} from '../src/mcpClient.js';

let server: Server;
let requests: number;
let status: number;
let spec: HttpMcpServerConfig;

beforeEach(async () => {
  requests = 0;
  status = 401;
  server = createServer((_req, res) => {
    requests += 1;
    res.writeHead(status).end('no');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  spec = {
    name: 'ha',
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    enabled: true,
    voice: true,
    voiceOff: [],
  };
  setMcpTokens({ [spec.url]: 'stale' });
});

afterEach(async () => {
  setMcpTokens({});
  setMcpOAuthCredentials({});
  setMcpRejectionListener(undefined);
  forgetMcpRejections();
  await new Promise((r) => server.close(r));
});

const connect = () => connectMcpClient(spec, { timeoutMs: 5000 });

describe.each([401, 403])('a server answering %i', (code) => {
  it('is asked once, refused after that, and the user told once', async () => {
    status = code;
    const told = vi.fn();
    setMcpRejectionListener(told);
    await expect(connect()).rejects.toThrow(/refused its credentials/);
    const asked = requests;
    await expect(connect()).rejects.toThrow(/refused its credentials/);
    await expect(connect()).rejects.toThrow(/refused its credentials/);
    expect(requests).toBe(asked);
    expect(told).toHaveBeenCalledTimes(1);
  });
});

it('asks again once the token has changed', async () => {
  await expect(connect()).rejects.toThrow(/refused/);
  const asked = requests;
  setMcpTokens({ [spec.url]: 'fresh' });
  await expect(connect()).rejects.toThrow(/refused/);
  expect(requests).toBeGreaterThan(asked);
});

it('does not treat a server error as a refusal', async () => {
  status = 500;
  const told = vi.fn();
  setMcpRejectionListener(told);
  await expect(connect()).rejects.not.toThrow(/refused its credentials/);
  const asked = requests;
  await expect(connect()).rejects.toThrow();
  expect(requests).toBeGreaterThan(asked);
  expect(told).not.toHaveBeenCalled();
});
